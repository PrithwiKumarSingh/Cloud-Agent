import {resolve} from 'node:path'
import OpenAI from "openai/index.js";
import type { ChatCompletion, ChatCompletionMessageParam, ChatCompletionMessageToolCall, ChatCompletionTool } from "openai/resources/chat";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

if(!GEMINI_API_KEY){
    throw new Error("Set GEMINI_API_KEY in apps/agent/.env")
}

const client = new OpenAI({
    apiKey: GEMINI_API_KEY,
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/"
});

const autoSearch = resolve(import.meta.dir, '../../autosearch-suggestion')

const tools: ChatCompletionTool[] = [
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

async function runBash(command:string) {
    const result = await Bun.$`bash -c ${command}`.nothrow().quiet();

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
    }
}

async function readFile(path:string) {
    const result = await Bun.$`cat ${path}`.nothrow().quiet();

    return {
        exitCode: result.exitCode,
        stdout: result.stdout.toString(),
        stderr: result.stderr.toString(),
    }
}

const messages: ChatCompletionMessageParam[] = [
    {
        role: 'system',
        content: 'You are a helpful coding agent. Use the tools and complete the task. that user want to know or do that. Give response in normal text not markdown formate.'
    },
    {
        role: 'user',
        content: `explain ${autoSearch} this project. i want to know everything about this project.`
    }
    
]

async function callLLM(messages:ChatCompletionMessageParam[]): Promise<ChatCompletion> {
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


async function getToolResponse(toolCall:ChatCompletionMessageToolCall): Promise<ChatCompletionMessageParam> {

        if(toolCall.type !== "function"){
            throw new Error("toolCall is not funtion type")
        }

        let resolved = false

        return new Promise(async(resolve)=>{

            let timer = setTimeout(()=>{
                if(!resolved){
                    resolve({
                        role: 'tool',
                        tool_call_id: toolCall.id,
                        content: JSON.stringify({
                            stderr: "Timeout while running tool"
                        }),
                    })
                }
            }, 5000)

            if(toolCall.function.name === "bash"){

            const {command} = JSON.parse(toolCall.function.arguments) as {command: string}
            console.log(`$ ${command}`)
            const toolResult = await runBash(command);

            resolved = true
            clearTimeout(timer)
            resolve({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: JSON.stringify(toolResult),
            })
        }else if(toolCall.function.name == "read_file"){
            const {path} = JSON.parse(toolCall.function.arguments) as {path: string}
            console.log(`$ toolCall: ReadFile ${path}`)
            const toolResult = await readFile(path);

            resolved = true
            clearTimeout(timer)
            resolve({
                role: 'tool',
                tool_call_id: toolCall.id,
                content: JSON.stringify(toolResult),
            })
        }
        })

        

        
    
}

const maxItereations = 30; 
let iterationCount = 0; 
let didReachMaxIterations = true;

while(iterationCount < maxItereations){
    iterationCount++;

    const response = await callLLM(messages);
    const choice = response.choices[0];

    if(!choice){
        throw new Error("Expected the model to return  choice")
    }

    const toolCalls = choice.message.tool_calls;

    if(!toolCalls || toolCalls.length === 0){
        didReachMaxIterations = false;
        break;
    }

    for(const toolCall of toolCalls){
        messages.push(await getToolResponse(toolCall))
    }
}

if(didReachMaxIterations){
    console.warn('Warning: Maximum iteration reached')
}

console.log(messages[messages.length - 1]?.content)