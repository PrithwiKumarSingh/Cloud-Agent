import {resolve} from 'node:path'
import OpenAI from "openai/index.js";
import type { ChatCompletion, ChatCompletionMessageParam, ChatCompletionMessageToolCall, ChatCompletionTool } from "openai/resources/chat";
import { Sandbox } from "@vercel/sandbox";
import { createInstallationToken, getAppBotIdentity, revokeInstallationToken } from './github';
import { readFile as readLocalFile } from 'node:fs/promises';

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if(!GEMINI_API_KEY){
    throw new Error("Set GEMINI_API_KEY in apps/agent/.env")
}

const client = new OpenAI({
    apiKey: GEMINI_API_KEY,
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/"
});

const { GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH, GITHUB_INSTALLATION_ID } = process.env;

if (!GITHUB_APP_ID || !GITHUB_APP_PRIVATE_KEY_PATH || !GITHUB_INSTALLATION_ID) {
  throw new Error('Set GITHUB_APP_ID, GITHUB_APP_PRIVATE_KEY_PATH and GITHUB_INSTALLATION_ID in apps/agent/.env');
}


const REPO_OWNER = 'PrithwiKumarSingh';
const REPO_NAME = 'SwiggyProject';
const REPO_URL = `https://github.com/${REPO_OWNER}/${REPO_NAME}`;
const REPO_PATH = "/vercel/SwiggyProject";

const githubApp = {
  appId: GITHUB_APP_ID,
  privateKey: await readLocalFile(
    GITHUB_APP_PRIVATE_KEY_PATH,
    'utf8'
  ),
};

console.log('Minting GitHub installation token...');
const githubToken = await createInstallationToken(githubApp, GITHUB_INSTALLATION_ID, REPO_NAME);
const botIdentity = await getAppBotIdentity(githubApp, githubToken.token);
console.log(`GitHub token expires at ${githubToken.expiresAt}`);



// Sandbox Implimentation 
console.log('Starting sandbox...');
const startTime = Date.now();

const sandbox = await Sandbox.create({
  resources: {
    vcpus: 1,
  },
  timeout: 15 * 60 * 1000,
  persistent: false,
  env: {
    GITHUB_TOKEN: githubToken.token,
    GH_TOKEN: githubToken.token,
  },
});

console.log(`It took ${(Date.now() - startTime) / 1000} seconds to start the sandbox`);
console.log('Sandbox started successfully');

// read the token from the env at use time so it is never written into .git/config

const gitConfigResult = await sandbox.runCommand({
  cmd: 'bash',
  args: [
    '-c',
    [
      `git config --global credential.helper '!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f'`,
      `git config --global user.name '${botIdentity.name}'`,
      `git config --global user.email '${botIdentity.email}'`,
    ].join(' && '),
  ],
  timeoutMs: 30_000,
});

if (gitConfigResult.exitCode !== 0) {
  throw new Error(
    `Git configuration failed: ${await gitConfigResult.stderr()}`
  );
}


const baseTools: ChatCompletionTool[] = [
    {
        type: 'function',
        function: {
            name: 'bash',
            description: "Run a bash command and return its stdout, stderr and exit code.",
            parameters: {
                type: 'object',
                properties: {
                    command: {
                        type: 'string'
                    },
                },
                required: ['command'],
            }
        }
    },
    {
        type: 'function',
        function: {
            name: 'read_file',
            description: "Read the content of the file and return its content.",
            parameters: {
                type: 'object',
                properties: {
                    path: {
                        type: 'string'
                    },
                },
                required: ['path'],
            }
        }
    }
]

const subAgentTool: ChatCompletionTool = {
    type: "function",
    function: {
        name: 'sub_agent',
        description: ' Delegate a difficult, self-contained task (deep investigation, multi-step analysis, tracing logic across many files) to sub-agent has its own fresh context and the same bash/read_file tools, but cannot see this conversation, so describe the task and any relevant context fully. Returns the sub-agent final report.',
        parameters: {
            type: 'object',
            properties: {
                task : {
                    type: 'string',
                    description: 'A complete, standalone description of what the sub-agent should do and what it should report back.',
                }
            },
            required: ['task']
        }
    }
}

const mainTools: ChatCompletionTool[] = [...baseTools, subAgentTool];



async function runBash(command:string) {
    // const result = await Bun.$`bash -c ${command}`.nothrow().quiet();
    try {

        const result = await sandbox.runCommand({
            cmd: "bash",
            args: ["-c", command],
            cwd: REPO_PATH,
            timeoutMs: 30_000,
        })

        return {
                exitCode: result.exitCode,
                stdout: await result.stdout(),
                stderr: await result.stderr(),
            }
    } catch (err) {
        return {
            exitCode: 1,
            stdout: "",
            stderr: err instanceof Error
                ? err.message
                : String(err),
        };
    }

    
}

async function readFile(path:string) {
    // const result = await Bun.$`cat ${path}`.nothrow().quiet();

    try{
        const absolutePath = resolve(REPO_PATH, path);

        const content = await sandbox.readFileToBuffer({
            path: absolutePath,
        });

        if (content === null) {
            return {
                exitCode: 1,
                stdout: "",
                stderr: `File not found: ${absolutePath}`,
            };
        }

    return {
        exitCode: 0,
        stdout: content.toString('utf8'),
        stderr: '',
    }
    }catch(err){
        return {
            exitCode: 1,
            stdout: "",
            stderr: err instanceof Error
                ? err.message
                : String(err),
        };
    }
}

const messages: ChatCompletionMessageParam[] = [
    {
        role: 'system',
        content: `You are a helpful coding agent running inside a sandbox. Use the bash tool to explore files before answering questions about them. For difficult, self-contained subtasks (deep investigations, tracing logic across many files), delegate to the sub_agent tool with a complete task description. The working directory is ${REPO_PATH}, a clone of ${REPO_OWNER}/${REPO_NAME}. Git is authenticated, so you can push branches to origin. To open a pull request, push a new branch (never push to the default branch) and call the GitHub API with the token in $GITHUB_TOKEN, e.g. curl -X POST -H "Authorization: Bearer $GITHUB_TOKEN" -H "Accept: application/vnd.github+json" https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/pulls -d '{"title":"...","head":"<branch>","base":"<default branch>","body":"..."}'. Never print or log the token.`
    },
    {
        role: 'user',
        content: `Can you update the readme of this to make it a lil more readable. No need to spend too much time doing it. ${REPO_PATH}.`
    }
    
]

async function callLLM(messages:ChatCompletionMessageParam[], tools: ChatCompletionTool[]): Promise<ChatCompletion> {
    const result = await client.chat.completions.create({
        model : "gemini-3.5-flash-lite",
        tools,
        messages: messages,


    })

    if(!('choices' in result)){
        throw new Error("Expected a non-streaming response")
    }
    
    const choice  = result.choices[0];

    if(!choice){
        throw new Error("Expected the model to return a choice")
    }

    messages.push(choice.message);
    return result;
}


async function runTool(
    toolCall: ChatCompletionMessageToolCall,
    tools: ChatCompletionTool[]
) {
    if (toolCall.type !== "function") {
        throw new Error("Not valid tool type");
    }

    const name = toolCall.function.name;

    if (!tools.some(
        (tool) => "function" in tool && tool.function.name === name
    )) {
        return {
            exitCode: 1,
            stdout: "",
            stderr: `Unknown tool: ${name}`
        };
    }

    if (name === "sub_agent") {
        const { task } = JSON.parse(
            toolCall.function.arguments
        ) as { task: string };

        console.log(`Tool: SubAgent > ${task}`);

        return { result: await runSubAgent(task) };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    const timeout = new Promise<{
        exitCode: number;
        stdout: string;
        stderr: string;
    }>((resolve) => {
        timer = setTimeout(() => {
            console.log("Timeout received");

            resolve({
                exitCode: 124,
                stdout: "",
                stderr: "Timeout while running the tool"
            });
        }, 30_000);
    });

    const run = async () => {
        if (name === "bash") {
            const { command } = JSON.parse(
                toolCall.function.arguments
            ) as { command: string };

            console.log(`Tool: Bash $ ${command}`);

            return runBash(command);
        }

        const { path } = JSON.parse(
            toolCall.function.arguments
        ) as { path: string };

        console.log(`Tool: ReadFile ${path}`);

        return readFile(path);
    };

    try {
        return await Promise.race([run(), timeout]);
    } finally {
        clearTimeout(timer);
    }
}

async function getToolResponse(toolCall: ChatCompletionMessageToolCall, tools: ChatCompletionTool[]): Promise<ChatCompletionMessageParam> {
  return {
    role: "tool",
    tool_call_id: toolCall.id,
    content: JSON.stringify(await runTool(toolCall, tools)),
  };
}

const MAX_CONTEXT_TOKEN = 100_000;
// system prompt + original user task are always kept verbatim
const PINNED_MESSAGE_COUNT = 2;

async function sumarizeMessages(messages:ChatCompletionMessageParam[]) {
    const pinned = messages.slice(0, PINNED_MESSAGE_COUNT);
    const history = messages.slice(PINNED_MESSAGE_COUNT);

    if(history.length === 0){
        return;
    }

    console.log(`Summarizing ${history.length} messages...`);

    const result = await client.chat.completions.create({
        model: "gemini-3.5-flash-lite",
        messages: [
            {
                role: 'system',
                content: 'You compress the working history of a coding agent so it can continue its task. Write a concise but complete summary covering: what has been explored, commands run and their key results, important file paths and contents/findings, decisions made, and what remains to be done. Do not drop facts the agent will need to finish the task.',
            },{
                role: 'user',
                content: `Original task: \n${JSON.stringify(pinned[1]?.content)} \n\nHistory to summarize:\n${JSON.stringify(history)}`,
            }
        ],
        stream: false,
    });

    if(!('choices' in result )){
        throw new Error('Expected a non-straming response');
    }

    const summary = result.choices[0]?.message.content

    if(!summary){
        throw new Error('Expected the model to return a summary');
    }

    messages.splice(PINNED_MESSAGE_COUNT, history.length, {
        role: 'user',
        content: `Summary of your progress so far (earlier messages were compacted to save context):\n\n${typeof summary === 'string' ? summary : JSON.stringify(summary)}\n\nContinue the task from here.`,
    })
}


// runAgent use to create sub_agent 
async function runAgent(messages:ChatCompletionMessageParam[], tools: ChatCompletionTool[], maxIterations: number, label: string ) {
    let iterationCount = 0;

    while(iterationCount < maxIterations){
        iterationCount++;

        const response = await callLLM(messages,tools);
        const contextTokens = (response.usage?.prompt_tokens ?? 0) + (response.usage?.completion_tokens ?? 0);
        console.log(`[${label}] Iteration ${iterationCount}: context ${contextTokens} tokens`)

        const choice = response.choices[0];

        if(!choice){
            throw new Error("Expected the model to return a choice");
        }

        const toolCalls = choice.message.tool_calls;

        if(!toolCalls || toolCalls.length === 0){
            return choice.message.content;
        }

        for(const toolCall of toolCalls){
            messages.push(await getToolResponse(toolCall, tools))
        }

        if(contextTokens > MAX_CONTEXT_TOKEN){
            await sumarizeMessages(messages);
        }
    }
}


async function runSubAgent(task: string) {
    const subMessages: ChatCompletionMessageParam[] =[
        {
            role: "system",
            content: "You are a sub-agent of a coding, running inside a sandbox. You have been delegated one specific task. user"
        },
        {
            role: 'user',
            content: task
        },
    ];

    const result = await runAgent(subMessages, baseTools, 30, 'sub-agent');
    console.log(`[Sub-agent] Done`);
    return result ?? 'The sub-agent did not produce a result.';
}

try {
    // Configure Git
    const gitConfigResult = await sandbox.runCommand({
        cmd: 'bash',
        args: [
            '-c',
            [
                `git config --global credential.helper '!f() { echo username=x-access-token; echo "password=$GITHUB_TOKEN"; }; f'`,
                `git config --global user.name '${botIdentity.name}'`,
                `git config --global user.email '${botIdentity.email}'`,
            ].join(' && '),
        ],
        timeoutMs: 30_000,
    });

    if (gitConfigResult.exitCode !== 0) {
        throw new Error(
            `Git configuration failed: ${await gitConfigResult.stderr()}`
        );
    }

    // Clone repository
    console.log(`Cloning ${REPO_URL}...`);

    const cloneResult = await sandbox.runCommand({
        cmd: "git",
        args: [
            "clone",
            "--depth",
            "1",
            REPO_URL,
            REPO_PATH,
        ],
        timeoutMs: 120_000,
    });

    if (cloneResult.exitCode !== 0) {
        throw new Error(
            `Git clone failed: ${await cloneResult.stderr()}`
        );
    }

    console.log("Repository cloned successfully");

    // Run main agent
    const finalAnswer = await runAgent(
        messages,
        mainTools,
        50,
        "main"
    );

    console.log(finalAnswer);

} finally {
    try {
        console.log("Stopping sandbox...");
        await sandbox.stop();
        console.log("Sandbox stopped successfully");
    } finally {
        await revokeInstallationToken(githubToken.token);
        console.log("GitHub installation token revoked");
    }
}