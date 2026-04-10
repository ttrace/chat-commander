import gemini from './gemini';
import openai from './openai';
import ollama from './ollama';
import type { Scenario } from '../../types';

export interface Provider {
  id: string;
  buildMessages: (opts: any) => any[];
  callSync?: (opts: { model?: string; messages: any[]; schema?: object; scenario?: Scenario; ollamaEndpoint?: string; allowedNextSpeakers?: string[] }) => Promise<string>;
  callStream?: (opts: { model?: string; messages: any[]; scenario?: Scenario; ollamaEndpoint?: string; allowedNextSpeakers?: string[] }) => AsyncIterable<string | { text: string }>;
}

export const PROVIDERS: Record<string, Provider> = {
  gemini,
  openai,
  ollama,
};
