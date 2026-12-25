/**
 * Connection settings for the worker's Firestore client. The client keeps one gRPC connection open
 * between ticks. When the box's network address changes, that connection is dead but nothing says
 * so: every call is sent into it and times out, and the tick hangs until the watchdog restarts the
 * process. That is the likely cause of the 2026-12-25 stall. With keepalive, a call in flight pings
 * the connection; no answer drops it, and the retry opens a fresh one.
 *
 * Pings go out only while a call is active, so an idle worker sends none. Ping time plus timeout
 * stays under the shortest timeout of the calls the worker makes: 60 s for writes, 300 s for reads.
 */
export const FIRESTORE_SETTINGS = {
  'grpc.keepalive_time_ms': 30 * 1000,
  'grpc.keepalive_timeout_ms': 10 * 1000,
} as const;
