import type { ChatFunctionTool, ChatMessages, ChatResult, ChatToolCall } from "@openrouter/sdk/models";
import { OpenRouter } from "@openrouter/sdk";
import {resolve} from 'node:path'

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;

if(!OPENROUTER_API_KEY){
    throw new Error("Set OPENROUTER_API_KEY in apps/agent/.env")
}

const openRouter = new OpenRouter({
    apiKey: OPENROUTER_API_KEY,
})

const TODO_APP_PATH = resolve(import.meta.dir, '../../todo-app')

const tools: ChatFunctionTool[] = [
    {
        type: 'function',
        function: {
            name: 'bash',
            description: "Run a bash command and return its stdout, stderr and exit code. Use it to explore the filesystem (ls, cat, find, grep, etc)",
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

const messages: ChatMessages[] = [
    {
        role: 'system',
        content: 'You are a helpful coding agent. Use the bash tool to explore files before answering questions about them.'
    },
    {
        role: 'user',
        content: `Can you tell me more about the project ${TODO_APP_PATH}`
    }
]

async function callLLM(messages:ChatMessages[]): Promise<ChatResult> {
    const result = await openRouter.chat.send({
        chatRequest: {
            model: 'google/gemini-3.5-flash-lite',
            tools,
            messages,
            stream: false,
        }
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


async function getToolResponse(toolCall:ChatToolCall): Promise<ChatMessages> {
    
    if(toolCall.function.name !== 'bash'){
        throw new Error(`Unknown tool: ${toolCall.function.name}`)
    }

    const {command} = JSON.parse(toolCall.function.arguments) as {command: string}

    console.log(`$ ${command}`)
    const toolResult = await runBash(command);

    return{
        role: 'tool',
        toolCallId: toolCall.id,
        content: JSON.stringify(toolResult),
    }
}

const maxItereations = 10; 
let iterationCount = 0; 
let didReachMaxIterations = true;

while(iterationCount < maxItereations){
    iterationCount++;

    const response = await callLLM(messages);
    const choice = response.choices[0];

    if(!choice){
        throw new Error("Expected the model to return  choice")
    }

    const toolCalls = choice.message.toolCalls;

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