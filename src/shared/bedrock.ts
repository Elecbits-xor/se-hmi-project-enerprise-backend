import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import createError from 'http-errors';
import { env } from '../config/env.js';
import { ConverseOptions } from './types/types.js';

/**
 * AWS Bedrock access. Kept generic so any AI feature can reuse it, and
 * model-agnostic: every model goes through bedrock-runtime's Converse API, which
 * exposes one request/response shape across the Bedrock catalogue (Nova, Claude,
 * gpt-oss, …). Switching models is just a BEDROCK_MODEL_ID change — no per-model
 * branching here.
 *
 * Auth uses a Bedrock API key (a bearer token), not IAM. Config is optional so
 * the app boots without it — callers get a clear 500 until modelId + key are set.
 */
if (env.bedrock.apiKey) {
  process.env.AWS_BEARER_TOKEN_BEDROCK = env.bedrock.apiKey;
}

const client =
  env.bedrock.modelId && env.bedrock.apiKey
    ? new BedrockRuntimeClient({
        region: env.bedrock.region,
        // Bedrock inference is slow — bound it so a stalled call can't hang the
        // request thread forever. Kept in step with the HTTP server's timeout.
        requestHandler: new NodeHttpHandler({
          connectionTimeout: 5000,
          requestTimeout: 120000,
        }),
      })
    : undefined;

const DEFAULT_MAX_TOKENS = 1500;

/**
 * Single-turn LLM call: a system prompt plus one user message (text blocks).
 * Returns the model's text output. Deterministic (temperature 0). `options`
 * tunes the per-call token cap (see ConverseOptions).
 */
export const converse = async (
  input: { system: string; content: ContentBlock[] },
  options: ConverseOptions = {},
): Promise<string> => {
  if (!client || !env.bedrock.modelId) {
    throw createError(500, 'Bedrock is not configured');
  }

  const res = await client.send(
    new ConverseCommand({
      modelId: env.bedrock.modelId,
      system: [{ text: input.system }],
      messages: [{ role: 'user', content: input.content }],
      inferenceConfig: {
        maxTokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
        temperature: 0,
      },
    }),
  );

  const text = (res.output?.message?.content ?? [])
    .map((block) => ('text' in block && block.text ? block.text : ''))
    .join('')
    .trim();

  if (!text) {
    throw createError(502, 'The AI returned an empty response', {
      code: 'AI_EMPTY_RESPONSE',
    });
  }

  return text;
};
