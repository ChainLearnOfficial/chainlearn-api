import { NodeSDK } from "@opentelemetry/sdk-node";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { ATTR_SERVICE_NAME } from "@opentelemetry/semantic-conventions";
import { FastifyInstrumentation } from "@opentelemetry/instrumentation-fastify";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { PgInstrumentation } from "@opentelemetry/instrumentation-pg";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";

const DEFAULT_OTLP_TRACES_ENDPOINT = "http://localhost:4318/v1/traces";

let sdk: NodeSDK | null = null;

export function resolveOtlpTracesEndpoint(): string {
  const tracesEndpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT?.trim();
  if (tracesEndpoint) {
    return tracesEndpoint;
  }

  const baseEndpoint = process.env.OTEL_EXPORTER_OTLP_ENDPOINT?.trim();
  if (baseEndpoint) {
    const normalizedBase = baseEndpoint.replace(/\/+$/, "");
    return normalizedBase.endsWith("/v1/traces")
      ? normalizedBase
      : `${normalizedBase}/v1/traces`;
  }

  return DEFAULT_OTLP_TRACES_ENDPOINT;
}

export function initTracing(serviceName = "chainlearn-api"): void {
  if (process.env.OTEL_SDK_DISABLED?.trim().toLowerCase() === "true") return;

  const endpoint = resolveOtlpTracesEndpoint();

  sdk = new NodeSDK({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: serviceName,
    }),
    traceExporter: new OTLPTraceExporter({ url: endpoint }),
    instrumentations: [
      new FastifyInstrumentation(),
      new HttpInstrumentation(),
      new PgInstrumentation(),
      new IORedisInstrumentation(),
    ],
  });

  sdk.start();
}

export async function shutdownTracing(): Promise<void> {
  if (sdk) {
    await sdk.shutdown();
    sdk = null;
  }
}
