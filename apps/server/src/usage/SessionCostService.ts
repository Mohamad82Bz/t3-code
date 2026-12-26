import { type ProjectId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  type SessionCost,
  UsageReadError,
  type UsageSessionThread,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts/usage";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { BUILT_IN_USAGE_DRIVERS } from "../provider/builtInDrivers.ts";
import * as UsageService from "./UsageService.ts";

export class SessionCostService extends Context.Service<
  SessionCostService,
  {
    readonly read: (threadId: ThreadId) => Effect.Effect<SessionCost, UsageReadError>;
    readonly readSummary: (input: UsageSummaryInput) => Effect.Effect<UsageSummary, UsageReadError>;
  }
>()("t3/usage/SessionCostService") {}

const usageProviderByDriver = new Map(
  BUILT_IN_USAGE_DRIVERS.flatMap(({ driverKind, usage }) =>
    usage ? [[driverKind, usage.provider] as const] : [],
  ),
);
const encodeSessionIds = Schema.encodeSync(Schema.fromJsonString(Schema.Array(Schema.String)));

const make = Effect.gen(function* () {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* UsageService.UsageService;

  const readSummary = Effect.fn("SessionCostService.readSummary")(function* (
    input: UsageSummaryInput,
  ) {
    const summary = yield* usage.readSummary(input);
    const sessions = new Map<string, Set<string>>();
    for (const bucket of summary.buckets) {
      for (const { sessionId } of bucket.sessionCosts ?? []) {
        if (sessionId === null) continue;
        const providers = sessions.get(sessionId) ?? new Set<string>();
        providers.add(bucket.provider);
        sessions.set(sessionId, providers);
      }
    }
    if (sessions.size === 0) return summary;

    const sessionIds = encodeSessionIds([...sessions.keys()]);
    const rows = yield* sql<{
      readonly session_id: string;
      readonly driver: Parameters<typeof usageProviderByDriver.get>[0];
      readonly thread_id: ThreadId;
      readonly title: string;
      readonly project_id: ProjectId;
      readonly project_title: string | null;
      readonly branch: string | null;
      readonly archived: number;
    }>`
      WITH requested(session_id) AS (SELECT value FROM json_each(${sessionIds})),
      refs AS (
        SELECT json_extract(p.payload_json, '$.nativeThreadRef.nativeId') AS session_id,
          p.driver, p.thread_id
        FROM orchestration_v2_projection_provider_threads AS p
        WHERE json_extract(p.payload_json, '$.nativeThreadRef.nativeId') IN (SELECT session_id FROM requested)
        UNION
        SELECT json_extract(a.payload_json, '$.nativeThreadId'), p.driver, a.thread_id
        FROM orchestration_v2_projection_run_attempts AS a
        JOIN orchestration_v2_projection_provider_threads AS p ON p.provider_thread_id = a.provider_thread_id
          AND p.thread_id = a.thread_id
        WHERE json_extract(a.payload_json, '$.nativeThreadId') IN (SELECT session_id FROM requested)
      )
      SELECT refs.session_id, refs.driver, t.thread_id, t.title, t.project_id, project.title AS project_title,
        json_extract(t.payload_json, '$.branch') AS branch, t.archived_at IS NOT NULL AS archived
      FROM refs
      JOIN orchestration_v2_projection_threads AS t ON t.thread_id = refs.thread_id
      LEFT JOIN projection_projects AS project ON project.project_id = t.project_id
      WHERE t.deleted_at IS NULL
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.catch((cause) =>
        Effect.logWarning("Could not read hourly usage thread metadata.", { cause }).pipe(
          Effect.as([]),
        ),
      ),
    );

    const threads = new Map<string, UsageSessionThread | null>();
    for (const row of rows) {
      const provider = usageProviderByDriver.get(row.driver);
      if (provider === undefined || !sessions.get(row.session_id)?.has(provider)) continue;
      const key = `${provider}:${row.session_id}`;
      const previous = threads.get(key);
      if (previous === null || (previous !== undefined && previous.threadId !== row.thread_id)) {
        threads.set(key, null);
      } else {
        threads.set(key, {
          provider,
          sessionId: row.session_id,
          threadId: row.thread_id,
          title: row.title,
          projectId: row.project_id,
          projectTitle: row.project_title,
          branch: row.branch,
          archived: row.archived === 1,
        });
      }
    }
    return {
      ...summary,
      sessionThreads: [...threads.values()].filter((thread) => thread !== null),
    };
  });

  const read = Effect.fn("SessionCostService.read")(function* (threadId: ThreadId) {
    const { providerThreads, attempts, runs } = yield* projections
      .getThreadRecords(threadId, ["providerThreads", "attempts", "runs"])
      .pipe(
        Effect.mapError(
          (cause) =>
            new UsageReadError({
              reason: "scanFailed",
              detail: "Thread usage could not be read.",
              cause,
            }),
        ),
      );
    const running = runs.some((run) =>
      ["preparing", "queued", "starting", "running", "waiting"].includes(run.status),
    );
    const sessions: UsageService.SessionUsageInput["sessions"][number][] = [];
    let unsupported = false;
    for (const thread of providerThreads) {
      const reader = BUILT_IN_USAGE_DRIVERS.find(
        (driver) => driver.driverKind === thread.driver,
      )?.usage;
      if (reader?.kind !== "transcripts") {
        unsupported = true;
        continue;
      }
      const nativeIds = new Set([
        ...(thread.nativeThreadRef?.nativeId == null ? [] : [thread.nativeThreadRef.nativeId]),
        ...attempts
          .filter(
            (attempt) =>
              attempt.providerThreadId === thread.id && attempt.nativeThreadId !== undefined,
          )
          .map((attempt) => attempt.nativeThreadId!),
      ]);
      for (const sessionId of nativeIds)
        sessions.push({
          provider: reader.provider,
          instanceId: thread.providerInstanceId,
          sessionId,
        });
    }
    if (unsupported)
      return {
        status: "failed",
        costUsd: null,
        running,
        records: 0,
        unpricedModels: [],
        message: "This provider does not expose attributable session usage yet.",
      } satisfies SessionCost;
    if (sessions.length === 0)
      return {
        status: running ? "calculating" : runs.length === 0 ? "ready" : "failed",
        costUsd: runs.length === 0 && !running ? 0 : null,
        running,
        records: 0,
        unpricedModels: [],
        message: "Waiting for the provider's session usage.",
      } satisfies SessionCost;
    return yield* usage.readSessionCost({ sessions, running });
  });
  return { read, readSummary };
});

export const layer = Layer.effect(SessionCostService, make);
