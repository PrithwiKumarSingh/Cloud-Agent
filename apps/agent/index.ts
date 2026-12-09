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

const messages: ChatCompletionMessageParam[] = [
    {
        role: 'system',
        content: 'You are a helpful coding agent. Use the bash tool to explore files before answering questions about them. Give response in normal text not markdown formate.'
    },
    {
        role: 'user',
        content: `add beautiful UI ${autoSearch} in this project to look frontend better. use tailwindcss to design things.`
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
        throw new Error("Unsopported tool call type")
    }
    
    if(toolCall.function.name !== 'bash'){
        throw new Error(`Unknown tool: ${toolCall.function.name}`)
    }

    const {command} = JSON.parse(toolCall.function.arguments) as {command: string}

    console.log(`$ ${command}`)
    const toolResult = await runBash(command);

    return{
        role: 'tool',
        tool_call_id: toolCall.id,
        content: JSON.stringify(toolResult),
    }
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