import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import createError from 'http-errors';
import { env } from '../config/env.js';

/**
 * AWS Bedrock access (Converse API). Kept generic so any AI feature can reuse it.
 *
 * Auth uses a Bedrock API key (a bearer token the SDK reads from the
 * AWS_BEARER_TOKEN_BEDROCK env), not IAM. Config is optional so the app boots
 * without it — callers get a clear 500 until the model id + key are set.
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
          requestTimeout: 60000,
        }),
      })
    : undefined;

const MAX_TOKENS = 8192;

/**
 * Single-turn Converse call: a system prompt plus one user message (text and/or
 * document blocks). Returns the model's concatenated text output. Deterministic
 * (temperature 0) — we want stable extraction, not creativity.
 */
export const converse = async (input: {
  system: string;
  content: ContentBlock[];
}): Promise<string> => {
  if (!client || !env.bedrock.modelId) {
    throw createError(500, 'Bedrock is not configured');
  }

  const res = await client.send(
    new ConverseCommand({
      modelId: env.bedrock.modelId,
      system: [{ text: input.system }],
      messages: [{ role: 'user', content: input.content }],
      inferenceConfig: { maxTokens: MAX_TOKENS, temperature: 0 },
    }),
  );

  return (res.output?.message?.content ?? [])
    .map((block) => ('text' in block && block.text ? block.text : ''))
    .join('')
    .trim();
};
