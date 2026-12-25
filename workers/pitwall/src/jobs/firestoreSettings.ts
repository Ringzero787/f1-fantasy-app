/**
 * Connection settings for the worker's Firestore client. The client keeps one gRPC connection open
 * between ticks. When the box's IPv6 address changes (the router renews it several times a day),
 * that connection is dead but nothing says so: every call is sent into it and times out, and the
 * tick hangs until the watchdog restarts the process (2026-12-25, 40 minutes). With keepalive, a
 * call in flight pings the connection; no answer drops it, and the retry opens a fresh one.
 *
 * Pings go out only while a call is active, so an idle worker sends none. Ping time plus timeout
 * stays under the 60 s Firestore allows most calls, so a dead connection is found within the first.
 */
export const FIRESTORE_SETTINGS = {
  'grpc.keepalive_time_ms': 30 * 1000,
  'grpc.keepalive_timeout_ms': 10 * 1000,
} as const;
