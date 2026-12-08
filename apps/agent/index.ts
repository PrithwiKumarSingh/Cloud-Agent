import type { ChatFunctionTool, ChatMessages, ChatResult, ChatToolCall } from "@openrouter/sdk/models";
import { OpenRouter } from "@openrouter/sdk";
import {resolve} from 'node:path'

const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;