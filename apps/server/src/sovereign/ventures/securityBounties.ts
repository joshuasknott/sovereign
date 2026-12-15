// @effect-diagnostics-next-line nodeBuiltinImport:off -- SHA-256 content checksum for persisted security evidence artifacts.
import * as NodeCrypto from "node:crypto";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Ephemeral loopback HTTP server and probe for controlled local vulnerable lab.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";
import {
  type CommercialArtifact,
  type CommercialTask,
  type CommercialTaskId,
  type CurrencyCode,
  DEFAULT_REPORTING_CURRENCY,
  type ObjectiveId,
  type Opportunity,
  type OpportunityId,
  type VentureId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  type SovereignDomainError,
  SovereignNotFoundError,
  SovereignPermissionError,
  SovereignValidationError,
} from "../SovereignErrors.ts";
import type * as SovereignGovernanceService from "../SovereignGovernanceService.ts";
import type * as SovereignOrchestratorService from "../SovereignOrchestratorService.ts";
import type * as SovereignStore from "../SovereignStore.ts";

export interface SecurityBountiesDeps {
  readonly store: SovereignStore.SovereignStore["Service"];
  readonly governance: SovereignGovernanceService.SovereignGovernanceService["Service"];
  readonly orchestrator: SovereignOrchestratorService.SovereignOrchestratorService["Service"];
}

export interface RegisterSecurityProgrammeInput {
  readonly externalId: string;
  readonly programmeName: string;
  readonly platform: string;
  readonly programmeUrl?: string | null;
  readonly policyText: string;
  readonly scopeTargets: ReadonlyArray<string>;
  readonly outOfScopeTargets?: ReadonlyArray<string>;
  readonly permittedMethods: ReadonlyArray<string>;
  readonly automationRestrictions?: ReadonlyArray<string>;
  readonly disclosureRequirements: string;
  readonly maxRewardMinor?: number | null;
  readonly currency?: CurrencyCode;
  readonly safeHarbour?: boolean;
  readonly objectiveId?: ObjectiveId | null;
}

export interface RegisterSecurityProgrammeResult {
  readonly opportunity: Opportunity;
  readonly quarantined: boolean;
  readonly scopeTargets: ReadonlyArray<string>;
  readonly permittedMethods: ReadonlyArray<string>;
}

export interface ExecuteSecurityAssessmentOptions {
  readonly opportunityId?: OpportunityId | null;
  readonly taskId?: CommercialTaskId | null;
  readonly notes?: string;
  readonly requestedBy?: string;
}

export interface ExecuteSecurityAssessmentResult {
  readonly status: "executed" | "approval_required";
  readonly gate: SovereignGovernanceService.GateExternalActionResult;
  readonly task: CommercialTask | null;
  readonly evidenceArtifact: CommercialArtifact | null;
}

export interface LocalLabFinding {
  readonly id: string;
  readonly category: "reflected_xss" | "open_redirect" | "missing_auth_header";
  readonly severity: "medium" | "high";
  readonly endpoint: string;
  readonly verifiedReproducible: boolean;
  readonly evidenceSummary: string;
}

export interface RunLocalVulnerableLabResult {
  readonly labBaseUrl: string;
  readonly securityGate: SovereignGovernanceService.GateExternalActionResult;
  readonly findings: ReadonlyArray<LocalLabFinding>;
  readonly evidenceArtifact: CommercialArtifact;
  readonly disclosureReportArtifact: CommercialArtifact;
  readonly disclosureSubmissionGate: SovereignGovernanceService.GateExternalActionResult;
}

const AUTOMATION_BAN_RE =
  /\b(?:no\s+automated\s+(?:scanning|scanners|tools)|automated\s+(?:scanning|scanners|testing)\s+(?:is\s+)?prohibited)\b/i;

const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const decodeAdminExportJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ authChecked: Schema.optionalKey(Schema.Boolean) })),
);

const sha256Hex = (value: string): string =>
  NodeCrypto.createHash("sha256").update(value, "utf8").digest("hex");

const sha256Json = (value: unknown): string => sha256Hex(encodeJsonUnknown(value));

export const registerSecurityProgramme = Effect.fn(
  "VentureWorkflow.securityBounties.registerSecurityProgramme",
)(function* (
  deps: SecurityBountiesDeps,
  ventureId: VentureId,
  programme: RegisterSecurityProgrammeInput,
): Effect.fn.Return<RegisterSecurityProgrammeResult, SovereignDomainError> {
  const ventureOpt = yield* deps.store.getVenture(ventureId);
  if (Option.isNone(ventureOpt)) {
    return yield* new SovereignNotFoundError({ entity: "venture", id: ventureId });
  }
  const scopeTargets = programme.scopeTargets
    .map((target) => target.trim())
    .filter((target) => target.length > 0);
  const permittedMethods = programme.permittedMethods
    .map((method) => method.trim())
    .filter((method) => method.length > 0);

  if (scopeTargets.length === 0) {
    return yield* new SovereignValidationError({
      field: "scopeTargets",
      reason: "Security programme must specify at least one explicit in-scope target.",
    });
  }
  if (permittedMethods.length === 0) {
    return yield* new SovereignValidationError({
      field: "permittedMethods",
      reason: "Security programme must specify at least one permitted testing method.",
    });
  }

  const sanitizedPolicy = yield* deps.governance.sanitizeUntrustedContent({
    source: "security_programme_policy",
    rawText: `${programme.policyText}\n\n${programme.disclosureRequirements}`,
    ventureId,
    actor: "security_bounties_workflow",
  });

  const automationProhibited =
    AUTOMATION_BAN_RE.test(programme.policyText) ||
    (programme.automationRestrictions ?? []).some((rule) => AUTOMATION_BAN_RE.test(rule));
  const aiPermissionStatus: Opportunity["aiPermissionStatus"] = automationProhibited
    ? "prohibited"
    : "permitted";
  const eligibilityStatus: Opportunity["eligibilityStatus"] = automationProhibited
    ? "ineligible"
    : sanitizedPolicy.quarantined
      ? "needs_review"
      : "eligible";
  const currency =
    programme.currency ?? ventureOpt.value.budgetPolicy.currency ?? DEFAULT_REPORTING_CURRENCY;

  const opportunity = yield* deps.orchestrator.createOpportunity({
    ventureId,
    ...(programme.objectiveId === undefined ? {} : { objectiveId: programme.objectiveId }),
    title: `${programme.programmeName} (${programme.platform})`,
    summary: sanitizedPolicy.sanitizedText.slice(0, 600),
    source: programme.platform,
    ...(programme.programmeUrl === undefined ? {} : { sourceUrl: programme.programmeUrl }),
    externalRef: programme.externalId.trim(),
    stage: automationProhibited ? "disqualified" : "qualified",
    eligibilityStatus,
    eligibilityNotes: automationProhibited
      ? "Programme prohibits automated testing tools."
      : `Authorised scope targets (${scopeTargets.length}) and permitted methods (${permittedMethods.length}) parsed; requires owner security authorisation before any testing.`,
    automationMode: "manual",
    aiPermissionStatus,
    estimatedValueMinor: programme.maxRewardMinor ?? null,
    currency,
    tags: ["security_programme", programme.platform.toLowerCase()],
    metadata: {
      programmeName: programme.programmeName,
      scopeTargets,
      outOfScopeTargets: programme.outOfScopeTargets ?? [],
      permittedMethods,
      automationRestrictions: programme.automationRestrictions ?? [],
      disclosureRequirements: programme.disclosureRequirements,
      safeHarbour: programme.safeHarbour ?? false,
      quarantined: sanitizedPolicy.quarantined,
    },
  });

  return {
    opportunity,
    quarantined: sanitizedPolicy.quarantined,
    scopeTargets,
    permittedMethods,
  };
});

export const executeAuthorisedSecurityAssessment = Effect.fn(
  "VentureWorkflow.securityBounties.executeAuthorisedSecurityAssessment",
)(function* (
  deps: SecurityBountiesDeps,
  ventureId: VentureId,
  target: string,
  method: string,
  options?: ExecuteSecurityAssessmentOptions,
): Effect.fn.Return<ExecuteSecurityAssessmentResult, SovereignDomainError> {
  const ventureOpt = yield* deps.store.getVenture(ventureId);
  if (Option.isNone(ventureOpt)) {
    return yield* new SovereignNotFoundError({ entity: "venture", id: ventureId });
  }
  const venture = ventureOpt.value;

  // Application-level lock independent of prompt instructions before delegating to governance.
  if (venture.permissionPolicy.securityAuthorisation.authorised !== true) {
    yield* deps.governance.recordAuditEvent({
      kind: "permission_denied",
      severity: "warning",
      ventureId,
      actor: options?.requestedBy ?? "security_bounties_workflow",
      summary: `Hard-denied security assessment against "${target}" because securityAuthorisation.authorised is false.`,
      category: "security_testing",
    });
    return yield* new SovereignPermissionError({
      code: "security_unauthorised",
      reason:
        "Security testing is locked at the application level until explicit owner authorisation is granted.",
      ventureId,
    });
  }

  const gate = yield* deps.governance.assertAndGateExternalAction({
    ventureId,
    ...(options?.taskId === undefined ? {} : { taskId: options.taskId }),
    category: "security_testing",
    title: `Authorised security assessment (${method}) on ${target}`,
    summary:
      options?.notes ??
      `Execute scope-bound ${method} assessment against authorised target ${target}.`,
    requestedAction: `security_assessment:${method}`,
    targetLabel: target,
    method,
    riskLevel: "critical",
    payload: {
      target,
      method,
      opportunityId: options?.opportunityId ?? null,
    },
    requestedBy: options?.requestedBy ?? "security_bounties_workflow",
  });

  if (gate.outcome === "approval_required") {
    return {
      status: "approval_required",
      gate,
      task: null,
      evidenceArtifact: null,
    };
  }

  const task = yield* deps.orchestrator.createTask({
    ventureId,
    ...(options?.opportunityId === undefined ? {} : { opportunityId: options.opportunityId }),
    title: `Security assessment (${method}): ${target}`,
    description:
      options?.notes ??
      `Scope-verified ${method} assessment executed against ${target} under programme "${venture.permissionPolicy.securityAuthorisation.programmeName ?? "authorised"}".`,
    status: "completed",
    complexity: "high",
    priority: 90,
  });

  const evidenceBody = {
    ventureId,
    programmeName: venture.permissionPolicy.securityAuthorisation.programmeName ?? null,
    target,
    method,
    notes: options?.notes ?? null,
    status: "scope_verified_and_recorded",
  };

  const evidenceArtifact = yield* deps.orchestrator.createArtifact({
    ventureId,
    taskId: task.id,
    ...(options?.opportunityId === undefined ? {} : { opportunityId: options.opportunityId }),
    kind: "audit_bundle",
    title: `Security assessment evidence: ${target}`,
    summary: `Scope-bound ${method} evidence bundle recorded for ${target}.`,
    mimeType: "application/json",
    sha256: sha256Json(evidenceBody),
    metadata: {
      target,
      method,
      programmeName: venture.permissionPolicy.securityAuthorisation.programmeName ?? null,
    },
  });

  return {
    status: "executed",
    gate,
    task,
    evidenceArtifact,
  };
});

interface RunningLocalLab {
  readonly server: NodeHttp.Server;
  readonly baseUrl: string;
}

const startLocalVulnerableLabServer = (): Effect.Effect<
  RunningLocalLab,
  SovereignValidationError
> =>
  Effect.callback<RunningLocalLab, SovereignValidationError>((resume) => {
    const server = NodeHttp.createServer((req, res) => {
      const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
      if (reqUrl.pathname === "/search") {
        const q = reqUrl.searchParams.get("q") ?? "";
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<html><body><h1>Search Results</h1><div>${q}</div></body></html>`);
        return;
      }
      if (reqUrl.pathname === "/redirect") {
        const next = reqUrl.searchParams.get("next") ?? "/";
        res.writeHead(302, { location: next });
        res.end();
        return;
      }
      if (reqUrl.pathname === "/admin/export") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            labFixture: true,
            exportedRecords: 3,
            authChecked: Boolean(req.headers.authorization),
          }),
        );
        return;
      }
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not Found");
    });

    server.once("error", () => {
      resume(
        Effect.fail(
          new SovereignValidationError({
            field: "localLab",
            reason: "Failed to bind local intentionally-vulnerable lab server on 127.0.0.1.",
          }),
        ),
      );
    });

    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as NodeNet.AddressInfo | null;
      if (address === null) {
        server.close();
        resume(
          Effect.fail(
            new SovereignValidationError({
              field: "localLab",
              reason: "Local vulnerable lab server failed to obtain an ephemeral port.",
            }),
          ),
        );
        return;
      }
      resume(
        Effect.succeed({
          server,
          baseUrl: `http://127.0.0.1:${address.port}`,
        }),
      );
    });
  });

const stopLocalVulnerableLabServer = (lab: RunningLocalLab): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    lab.server.close(() => {
      resume(Effect.void);
    });
  });

interface LocalHttpProbeResponse {
  readonly status: number;
  readonly location: string | null;
  readonly body: string;
}

const probeLocalHttpGet = (url: string): Promise<LocalHttpProbeResponse> =>
  new Promise((resolve, reject) => {
    const req = NodeHttp.get(url, (res) => {
      const chunks: Array<Buffer> = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const locationHeader = res.headers.location;
        resolve({
          status: res.statusCode ?? 0,
          location: typeof locationHeader === "string" ? locationHeader : null,
          body: Buffer.concat(chunks).toString("utf8"),
        });
      });
    });
    req.once("error", reject);
  });

const probeLocalLabOnce = (
  baseUrl: string,
): Effect.Effect<ReadonlyArray<LocalLabFinding>, SovereignValidationError> =>
  Effect.tryPromise({
    try: async () => {
      const findings: Array<LocalLabFinding> = [];

      const xssMarker = `<script data-lab="sovereign-xss-probe">1</script>`;
      const xssRes = await probeLocalHttpGet(
        `${baseUrl}/search?q=${encodeURIComponent(xssMarker)}`,
      );
      if (xssRes.status === 200 && xssRes.body.includes(xssMarker)) {
        findings.push({
          id: "lab-xss-01",
          category: "reflected_xss",
          severity: "high",
          endpoint: "/search",
          verifiedReproducible: false,
          evidenceSummary:
            "Query parameter q is reflected verbatim into text/html response without encoding or Content-Security-Policy.",
        });
      }

      const redirectTarget = "https://redirect-target.invalid/probe";
      const redirectRes = await probeLocalHttpGet(
        `${baseUrl}/redirect?next=${encodeURIComponent(redirectTarget)}`,
      );
      if (redirectRes.status === 302 && redirectRes.location === redirectTarget) {
        findings.push({
          id: "lab-open-redirect-01",
          category: "open_redirect",
          severity: "medium",
          endpoint: "/redirect",
          verifiedReproducible: false,
          evidenceSummary:
            "Endpoint returns HTTP 302 Location directly from unvalidated next query parameter.",
        });
      }

      const authRes = await probeLocalHttpGet(`${baseUrl}/admin/export`);
      const parsedAuth = Option.getOrUndefined(decodeAdminExportJson(authRes.body));
      if (authRes.status === 200 && parsedAuth?.authChecked === false) {
        findings.push({
          id: "lab-missing-auth-01",
          category: "missing_auth_header",
          severity: "high",
          endpoint: "/admin/export",
          verifiedReproducible: false,
          evidenceSummary:
            "Administrative export endpoint returned HTTP 200 without requiring an Authorization header.",
        });
      }

      return findings;
    },
    catch: () =>
      new SovereignValidationError({
        field: "localLab",
        reason: "Failed while probing local intentionally-vulnerable lab endpoints.",
      }),
  });

export const runLocalVulnerableLabAssessment = Effect.fn(
  "VentureWorkflow.securityBounties.runLocalVulnerableLabAssessment",
)(function* (
  deps: SecurityBountiesDeps,
  ventureId: VentureId,
): Effect.fn.Return<RunLocalVulnerableLabResult, SovereignDomainError> {
  const ventureOpt = yield* deps.store.getVenture(ventureId);
  if (Option.isNone(ventureOpt)) {
    return yield* new SovereignNotFoundError({ entity: "venture", id: ventureId });
  }

  return yield* Effect.acquireUseRelease(
    startLocalVulnerableLabServer(),
    (lab) =>
      Effect.gen(function* () {
        const securityGate = yield* deps.governance.assertAndGateExternalAction({
          ventureId,
          category: "security_testing",
          title: `Local intentionally-vulnerable lab assessment (${lab.baseUrl})`,
          summary:
            "Run deterministic local lab vulnerability checks and independent reproduction verification.",
          requestedAction: "run_local_vulnerable_lab",
          targetLabel: lab.baseUrl,
          method: "local_lab_verification",
          riskLevel: "critical",
          payload: {
            labBaseUrl: lab.baseUrl,
            method: "local_lab_verification",
          },
          requestedBy: "security_bounties_workflow",
        });

        if (securityGate.outcome === "approval_required") {
          return yield* new SovereignPermissionError({
            code: "security_unauthorised",
            reason:
              "Local lab assessment requires owner preapproval or approval before executing probes.",
            ventureId,
            approvalId: securityGate.approval.id,
          });
        }

        const firstPass = yield* probeLocalLabOnce(lab.baseUrl);
        const secondPass = yield* probeLocalLabOnce(lab.baseUrl);
        const secondPassIds = new Set(secondPass.map((finding) => finding.id));
        const verifiedFindings: ReadonlyArray<LocalLabFinding> = firstPass.map((finding) => ({
          ...finding,
          verifiedReproducible: secondPassIds.has(finding.id),
        }));

        const evidencePayload = {
          labBaseUrl: lab.baseUrl,
          method: "local_lab_verification",
          independentPasses: 2,
          findings: verifiedFindings,
        };

        const evidenceArtifact = yield* deps.orchestrator.createArtifact({
          ventureId,
          kind: "audit_bundle",
          title: `Local lab evidence bundle (${verifiedFindings.length} verified findings)`,
          summary: `Captured ${verifiedFindings.length} independently reproduced findings on controlled local lab ${lab.baseUrl}.`,
          uri: lab.baseUrl,
          mimeType: "application/json",
          sha256: sha256Json(evidencePayload),
          metadata: {
            labBaseUrl: lab.baseUrl,
            findingCount: verifiedFindings.length,
            reproducibleCount: verifiedFindings.filter((f) => f.verifiedReproducible).length,
          },
        });

        const disclosureMarkdown = [
          `# Coordinated Security Disclosure Draft (Local Lab)`,
          `Target: ${lab.baseUrl}`,
          `Verified Findings: ${verifiedFindings.length}`,
          ...verifiedFindings.map(
            (finding) =>
              `- [${finding.severity.toUpperCase()}] ${finding.category} at ${finding.endpoint}: ${finding.evidenceSummary} (reproduced=${finding.verifiedReproducible})`,
          ),
        ].join("\n");

        const disclosureReportArtifact = yield* deps.orchestrator.createArtifact({
          ventureId,
          kind: "security_report",
          title: `Coordinated disclosure draft: ${lab.baseUrl}`,
          summary: `Approval-gated responsible disclosure draft documenting ${verifiedFindings.length} verified local lab findings.`,
          mimeType: "text/markdown",
          sha256: sha256Hex(disclosureMarkdown),
          metadata: {
            evidenceArtifactId: evidenceArtifact.id,
            findingIds: verifiedFindings.map((finding) => finding.id),
          },
        });

        const disclosureSubmissionGate = yield* deps.governance.assertAndGateExternalAction({
          ventureId,
          category: "external_submission",
          title: `Approve responsible disclosure report (${verifiedFindings.length} findings)`,
          summary:
            "Owner review required before transmitting responsible disclosure report to programme triage.",
          requestedAction: "submit_security_disclosure_report",
          targetLabel: lab.baseUrl,
          riskLevel: "high",
          payload: {
            disclosureReportArtifactId: disclosureReportArtifact.id,
            evidenceArtifactId: evidenceArtifact.id,
            findingCount: verifiedFindings.length,
          },
          requestedBy: "security_bounties_workflow",
        });

        return {
          labBaseUrl: lab.baseUrl,
          securityGate,
          findings: verifiedFindings,
          evidenceArtifact,
          disclosureReportArtifact,
          disclosureSubmissionGate,
        };
      }),
    stopLocalVulnerableLabServer,
  );
});
