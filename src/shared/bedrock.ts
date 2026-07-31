import {
  BedrockRuntimeClient,
  ConverseCommand,
  InvokeModelCommand,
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
 *
 * Embeddings go through `invokeModel` rather than Converse: Converse is a chat
 * API and has no embedding shape, so the two live side by side on one client.
 */
if (env.bedrock.apiKey) {
  process.env.AWS_BEARER_TOKEN_BEDROCK = env.bedrock.apiKey;
}

// The key alone builds the client; each call guards on the model id it needs, so
// configuring only embeddings (or only chat) leaves the other cleanly disabled.
const client = env.bedrock.apiKey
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
 * Embed one piece of text, returning an L2-normalised vector.
 *
 * `dimensions` is the caller's to state: a query vector and the document vectors
 * it is compared against must come from the same model at the same width, or
 * every similarity is meaningless and nothing here can detect it. Only the
 * feature that owns a corpus knows what width it was built at, so this client
 * stays generic and verifies it got back what was asked for.
 */
export const embed = async (text: string, dimensions: number): Promise<number[]> => {
  if (!client || !env.bedrock.embeddingModelId) {
    throw createError(500, 'Bedrock embeddings model is not configured', {
      code: 'BEDROCK_EMBEDDINGS_UNCONFIGURED',
    });
  }

  const res = await client.send(
    new InvokeModelCommand({
      modelId: env.bedrock.embeddingModelId,
      contentType: 'application/json',
      accept: 'application/json',
      body: JSON.stringify({ inputText: text, dimensions, normalize: true }),
    }),
  );

  const parsed = JSON.parse(Buffer.from(res.body).toString('utf8')) as {
    embedding?: number[];
  };

  if (!parsed.embedding || parsed.embedding.length !== dimensions) {
    throw createError(502, 'The embedding model returned an unusable vector', {
      code: 'BEDROCK_EMBEDDING_INVALID',
    });
  }

  return parsed.embedding;
};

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
    throw createError(500, 'Bedrock Converse model is not configured');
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
