export interface OpenApiDocument {
  openapi: "3.1.0";
  info: {
    title: string;
    version: string;
    description: string;
  };
  servers: Array<{ url: string; description: string }>;
  components: {
    securitySchemes: Record<string, Record<string, unknown>>;
    parameters: Record<string, Record<string, unknown>>;
    schemas: Record<string, Record<string, unknown>>;
  };
  paths: Record<string, Record<string, unknown>>;
}

const TRACE_ID_PARAM_REF = { $ref: "#/components/parameters/XTraceId" };
const IDEMPOTENCY_KEY_PARAM_REF = { $ref: "#/components/parameters/IdempotencyKey" };
const MUTATING_METHODS = new Set(["post", "put", "patch"]);

function attachIdempotencyKey(
  paths: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const result: Record<string, Record<string, unknown>> = {};
  for (const [pathKey, pathItem] of Object.entries(paths)) {
    const updatedPathItem: Record<string, unknown> = {};
    for (const [method, operation] of Object.entries(pathItem)) {
      if (MUTATING_METHODS.has(method.toLowerCase()) && operation && typeof operation === "object") {
        const op = operation as Record<string, unknown>;
        const existingParams = Array.isArray(op.parameters) ? op.parameters : [];
        const hasIdempotency = existingParams.some(
          (p) =>
            p &&
            typeof p === "object" &&
            (p as Record<string, unknown>).$ref === IDEMPOTENCY_KEY_PARAM_REF.$ref,
        );
        updatedPathItem[method] = {
          ...op,
          parameters: hasIdempotency
            ? existingParams
            : [...existingParams, IDEMPOTENCY_KEY_PARAM_REF],
        };
      } else {
        updatedPathItem[method] = operation;
      }
    }
    result[pathKey] = updatedPathItem;
  }
  return result;
}
const ERROR_RESPONSE = {
  description: "Error response",
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/ErrorResponse" },
    },
  },
};

const CONSUMER_SECURITY = [{ ConsumerClientId: [], ConsumerClientSecret: [] }];
const BEARER_SECURITY = [{ BearerAuth: [] }];
const CONSUMER_AND_BEARER_SECURITY = [
  { ConsumerClientId: [], ConsumerClientSecret: [], BearerAuth: [] },
];
const BROWSER_SECURITY = [{ BrowserSession: [] }];
const RECOVERY_SECURITY = [{ SecurityRecoveryKey: [] }];

function jsonBody(schemaRef: string) {
  return {
    required: true,
    content: {
      "application/json": {
        schema: { $ref: schemaRef },
      },
    },
  };
}

function jsonResponse(description: string, schemaRef: string) {
  return {
    description,
    content: {
      "application/json": {
        schema: { $ref: schemaRef },
      },
    },
  };
}

function consumerProductReadOperation(
  operationId: string,
  summary: string,
  responseDescription: string,
  errorStatus: "401" | "403",
) {
  return {
    operationId,
    summary,
    tags: ["Consumer Members"],
    security: CONSUMER_AND_BEARER_SECURITY,
    parameters: [
      TRACE_ID_PARAM_REF,
      {
        name: "organizationId",
        in: "query",
        required: true,
        schema: { type: "string", format: "uuid" },
      },
    ],
    responses: {
      "200": jsonResponse(
        responseDescription,
        "#/components/schemas/GenericJsonObject",
      ),
      [errorStatus]: ERROR_RESPONSE,
    },
  };
}

function pathParam(name: string, description: string) {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema: { type: "string" },
  };
}

export function buildOpenApiSpec(): OpenApiDocument {
  return {
    openapi: "3.1.0",
    info: {
      title: "Perminister API",
      version: "0.1.0",
      description:
        "Shared organization, team, identity, and authorization block API for consumer applications.",
    },
    servers: [{ url: "/", description: "Current Perminister host" }],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
          description: "Session JWT or service API key passed as Authorization: Bearer <token>.",
        },
        ConsumerClientId: {
          type: "apiKey",
          in: "header",
          name: "X-Perminister-Client-Id",
          description: "Registered consumer application client identifier.",
        },
        ConsumerClientSecret: {
          type: "apiKey",
          in: "header",
          name: "X-Perminister-Client-Secret",
          description: "Registered consumer application client secret.",
        },
        BrowserSession: {
          type: "apiKey",
          in: "cookie",
          name: "__Host-perminister_session",
          description: "Production browser session cookie. Browser writes also require a same-origin request.",
        },
        SecurityRecoveryKey: {
          type: "apiKey",
          in: "header",
          name: "X-Perminister-Security-Recovery-Key",
          description: "Temporary operator credential for an explicitly enabled private maintenance runtime.",
        },
      },
      parameters: {
        XTraceId: {
          name: "X-Trace-Id",
          in: "header",
          required: false,
          description: "Optional cross-block correlation trace identifier.",
          schema: { type: "string", maxLength: 128 },
        },
        IdempotencyKey: {
          name: "Idempotency-Key",
          in: "header",
          required: false,
          description:
            "Optional caller-supplied key to safely retry mutating requests without duplicating side effects.",
          schema: { type: "string", minLength: 1, maxLength: 255 },
        },
      },
      schemas: {
        InvitationCompletionResponse: {
          type: "object",
          required: ["subjectId", "organizationId", "productId", "invitationId", "role", "accessRoleIds"],
          properties: {
            subjectId: { type: "string", format: "uuid" },
            organizationId: { type: "string", format: "uuid" },
            productId: { type: "string" },
            invitationId: { type: "string", format: "uuid" },
            role: { type: "string", enum: ["owner", "admin", "member"], description: "Current product management role." },
            accessRoleIds: { type: "array", items: { type: "string" }, description: "Current active product catalog role IDs." },
          },
        },
        ErrorResponse: {
          type: "object",
          required: ["type", "title", "status", "retryable"],
          properties: {
            type: {
              type: "string",
              description: "URI reference identifying the problem type (RFC 9457).",
            },
            title: {
              type: "string",
              description: "Short, human-readable summary of the problem type.",
            },
            status: {
              type: "integer",
              description: "HTTP status code.",
            },
            detail: {
              type: "string",
              description: "Human-readable explanation specific to this occurrence.",
            },
            instance: {
              type: "string",
              description: "URI reference identifying the specific occurrence.",
            },
            retryable: {
              type: "boolean",
              description: "Whether the caller may safely retry the request.",
            },
            traceId: {
              type: "string",
              description: "Correlation trace ID (mirrors X-Trace-Id).",
            },
            error: {
              type: "string",
              description: "Legacy/compact error message alias.",
            },
          },
        },
        HealthResponse: {
          type: "object",
          properties: {
            status: { type: "string" },
            ok: { type: "boolean" },
          },
          additionalProperties: true,
        },
        AuthorizationRequest: {
          type: "object",
          required: ["organizationId", "productId", "resourceKind", "action"],
          properties: {
            organizationId: { type: "string", format: "uuid" },
            productId: { type: "string" },
            resourceKind: { type: "string", enum: ["product", "project", "workspace"] },
            resourceId: { type: "string" },
            action: { type: "string" },
            resource: { type: "string", format: "uri" },
          },
        },
        AuthorizationResponse: {
          type: "object",
          required: ["authorized"],
          properties: {
            authorized: { type: "boolean" },
            subjectId: { type: "string" },
            servicePrincipalId: { type: "string" },
          },
        },
        ConsumerTokenRequest: {
          type: "object",
          required: ["grant_type", "code", "code_verifier"],
          properties: {
            grant_type: { type: "string", enum: ["authorization_code"] },
            code: { type: "string" },
            code_verifier: { type: "string" },
            redirect_uri: { type: "string", format: "uri" },
          },
        },
        ConsumerSessionResponse: {
          type: "object",
          required: ["authenticated"],
          properties: {
            authenticated: { type: "boolean" },
            sessionToken: { type: "string" },
            account: {
              type: "object",
              properties: {
                subjectId: { type: "string" },
                email: { type: ["string", "null"] },
                username: { type: ["string", "null"] },
              },
            },
            session: {
              type: "object",
              properties: {
                expiresAt: { type: "string", format: "date-time" },
              },
            },
            organizations: {
              type: "array",
              items: { type: "object", additionalProperties: true },
            },
          },
          additionalProperties: true,
        },
        ErrorMessageResponse: {
          type: "object",
          required: ["error"],
          properties: {
            error: { type: "string" },
          },
          additionalProperties: false,
        },
        GenericJsonObject: {
          type: "object",
          additionalProperties: true,
        },
      },
    },
    paths: attachIdempotencyKey({
      "/api/auth/consumer/company": {
        get: {
          operationId: "getConsumerCompany",
          summary: "Read a registered company binding",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, { name: "externalId", in: "query", required: true, schema: { type: "string" } }],
          responses: { "200": jsonResponse("Company binding", "#/components/schemas/GenericJsonObject"), "404": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
        post: {
          operationId: "registerConsumerCompany",
          summary: "Request a company or bind an approved organization",
          description: "Requires integration onboarding. Supply externalId and either name or organizationId. New organizations require approval.",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: { "200": jsonResponse("Company status", "#/components/schemas/GenericJsonObject"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "403": ERROR_RESPONSE },
        },
      },
      "/api/auth/consumer/sessions/revoke": {
        post: {
          operationId: "revokeConsumerSubjectSessions",
          summary: "Revoke one session or all product sessions for an account",
          description: "Requires an authorized platform administrator. Supply organizationId, subjectId and optionally sessionId.",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: { "200": jsonResponse("Revocation completed", "#/components/schemas/GenericJsonObject"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "403": ERROR_RESPONSE },
        },
      },
      "/api/auth/consumer/invitations": {
        post: {
          operationId: "createConsumerProductInvitation",
          summary: "Send an opt-in product invitation",
          description: "Requires the invitation API policy, a product owner or administrator session, and invitations:write for resource-bound sessions. Reuse requestId only for identical retries. A callback requires an unpredictable state value.",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: {
            required: true,
            content: { "application/json": { schema: {
              type: "object", required: ["organizationId", "requestId", "email"],
              properties: {
                organizationId: { type: "string", format: "uuid" }, requestId: { type: "string", format: "uuid" },
                email: { type: "string", format: "email", maxLength: 320 }, role: { type: "string", enum: ["member", "admin"] },
                accessRoleId: { type: "string", maxLength: 128 }, state: { type: "string", pattern: "^[A-Za-z0-9_-]{32,128}$" },
              },
            } } },
          },
          responses: { "200": jsonResponse("Invitation sent or previously sent", "#/components/schemas/GenericJsonObject"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "403": ERROR_RESPONSE, "409": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/auth/consumer/invitations/complete": {
        post: {
          operationId: "redeemConsumerInvitationCompletion",
          summary: "Redeem a single-use invitation completion code",
          description: "Server-to-server exchange using the registered client credentials. The app must validate callback state and its own user identity before granting access.",
          tags: ["Consumer Members"], security: CONSUMER_SECURITY, parameters: [TRACE_ID_PARAM_REF],
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["code"], properties: { code: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" } },
          } } } },
          responses: { "200": jsonResponse("Invitation and current membership details", "#/components/schemas/InvitationCompletionResponse"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/auth/consumer/invitations/verification": {
        post: {
          operationId: "verifyConsumerProductInvitation",
          summary: "Inspect or approve an invitation before membership is granted",
          description: "Use confidential client credentials. Inspect identifies the invitee. Approve only after the product verifies that identity; returns a short-lived Perminister return URL.",
          tags: ["Consumer Members"], security: CONSUMER_SECURITY, parameters: [TRACE_ID_PARAM_REF],
          requestBody: { required: true, content: { "application/json": { schema: {
            type: "object", required: ["code", "action"], properties: {
              code: { type: "string", pattern: "^[A-Za-z0-9_-]{43}$" }, action: { type: "string", enum: ["inspect", "approve"] },
            },
          } } } },
          responses: { "200": jsonResponse("Verified identity or return URL", "#/components/schemas/GenericJsonObject"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/security/client-policy": {
        post: {
          operationId: "manageClientSecurityPolicy",
          summary: "Read or update an app client's security policy",
          description: "Same-origin browser request. Supply organizationId, productId and clientId. Updates require a policy, password and, when enrolled, an MFA code.",
          tags: ["Security"],
          security: BROWSER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: { "200": jsonResponse("Client policy", "#/components/schemas/GenericJsonObject"), "401": ERROR_RESPONSE, "403": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/security/mfa": {
        post: {
          operationId: "verifyOrEnrollMfa",
          summary: "Enroll or verify an authenticator",
          description: "Same-origin browser request. Supply clientId and operation (begin, enroll or verify). Begin requires a password; enroll and verify require a code.",
          tags: ["Security"],
          security: BROWSER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: { "200": jsonResponse("Enrollment or verification result", "#/components/schemas/GenericJsonObject"), "400": ERROR_RESPONSE, "401": ERROR_RESPONSE, "403": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/operations/security-recovery/reset-after-restore": {
        post: {
          operationId: "resetSecurityAfterRestore",
          summary: "Invalidate sessions and reset MFA after a primary-store restore",
          description: "Private maintenance runtime only. Stop normal traffic and writers first. Review restored permissions and credentials before resuming.",
          tags: ["Security Operations"],
          security: RECOVERY_SECURITY,
          responses: { "200": jsonResponse("Reset completed", "#/components/schemas/GenericJsonObject"), "403": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/operations/security-recovery/reset-mfa": {
        post: {
          operationId: "resetSecurityMfa",
          summary: "Reset an authenticator and revoke the subject's sessions",
          description: "Private maintenance runtime only. Verify the subject's identity before resetting. Supply subjectId.",
          tags: ["Security Operations"],
          security: RECOVERY_SECURITY,
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: { "200": jsonResponse("Authenticator reset", "#/components/schemas/GenericJsonObject"), "403": ERROR_RESPONSE, "503": ERROR_RESPONSE },
        },
      },
      "/api/openapi.json": {
        get: {
          operationId: "getOpenApiSpec",
          summary: "Get OpenAPI 3.1 specification",
          tags: ["System"],
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("OpenAPI 3.1 document", "#/components/schemas/GenericJsonObject"),
          },
        },
      },
      "/api/health": {
        get: {
          operationId: "getHealth",
          summary: "Service health status",
          tags: ["System"],
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Healthy", "#/components/schemas/HealthResponse"),
          },
        },
      },
      "/api/live": {
        get: {
          operationId: "getLiveness",
          summary: "Liveness probe",
          tags: ["System"],
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Live", "#/components/schemas/HealthResponse"),
          },
        },
      },
      "/api/ready": {
        get: {
          operationId: "getReadiness",
          summary: "Readiness probe",
          tags: ["System"],
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Ready", "#/components/schemas/HealthResponse"),
            "503": ERROR_RESPONSE,
          },
        },
      },
      "/api/authorize": {
        post: {
          operationId: "authorizeAction",
          summary: "Evaluate whether a bearer token or API key is authorized for an action",
          tags: ["Authorization"],
          security: BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/AuthorizationRequest"),
          responses: {
            "200": jsonResponse("Authorized", "#/components/schemas/AuthorizationResponse"),
            "400": ERROR_RESPONSE,
            "401": ERROR_RESPONSE,
            "403": jsonResponse("Denied", "#/components/schemas/AuthorizationResponse"),
          },
        },
      },
      "/api/auth/consumer/token": {
        post: {
          operationId: "exchangeConsumerToken",
          summary: "Exchange a consumer PKCE authorization code for a session token",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/ConsumerTokenRequest"),
          responses: {
            "200": jsonResponse("Session issued", "#/components/schemas/ConsumerSessionResponse"),
            "400": ERROR_RESPONSE,
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/self-service-project": {
        post: {
          operationId: "createConsumerSelfServiceProject",
          summary: "Create or retrieve the authenticated consumer's personal project",
          description:
            "Requires the registered consumer client credentials and a signed-in, verified consumer session. Requires public registration and personal project provisioning to be enabled for the client. New provisioning may be paused by the configured signup policy while existing personal projects remain accessible.",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Personal project provisioned", "#/components/schemas/GenericJsonObject"),
            "401": jsonResponse("Authentication required", "#/components/schemas/ErrorMessageResponse"),
            "403": jsonResponse("The request is not allowed", "#/components/schemas/ErrorMessageResponse"),
            "503": jsonResponse("The service is temporarily unavailable", "#/components/schemas/ErrorMessageResponse"),
          },
        },
      },
      "/api/auth/consumer/session": {
        get: {
          operationId: "getConsumerSession",
          summary: "Inspect the current consumer session",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Current session", "#/components/schemas/ConsumerSessionResponse"),
            "401": ERROR_RESPONSE,
          },
        },
        delete: {
          operationId: "revokeConsumerSession",
          summary: "Revoke the current consumer session",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Session revoked", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/login": {
        post: {
          operationId: "consumerLogin",
          summary: "Authenticate a consumer account",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Authenticated", "#/components/schemas/ConsumerSessionResponse"),
            "400": ERROR_RESPONSE,
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/register": {
        post: {
          operationId: "consumerRegister",
          summary: "Register a new consumer account",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Registered", "#/components/schemas/ConsumerSessionResponse"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/email-verification": {
        post: {
          operationId: "consumerEmailVerification",
          summary: "Request or confirm consumer email verification",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Verification processed", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/password": {
        patch: {
          operationId: "consumerUpdatePassword",
          summary: "Update password for the authenticated consumer account",
          tags: ["Consumer Auth"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Password updated", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/password/setup": {
        post: {
          operationId: "completeRequiredConsumerPasswordSetup",
          summary: "Complete required password setup before consumer sign-in",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Password setup completed with a fresh session", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
            "403": ERROR_RESPONSE,
            "404": ERROR_RESPONSE,
            "409": ERROR_RESPONSE,
            "429": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/password-recovery": {
        post: {
          operationId: "consumerPasswordRecovery",
          summary: "Start or complete consumer password recovery",
          tags: ["Consumer Auth"],
          security: CONSUMER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Recovery processed", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/accounts": {
        get: {
          operationId: "listConsumerAccounts",
          summary: "List consumer accounts",
          tags: ["Consumer Accounts"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Accounts list", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
        post: {
          operationId: "createConsumerAccount",
          summary: "Create a consumer account",
          tags: ["Consumer Accounts"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Account created", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/accounts/{subjectId}": {
        patch: {
          operationId: "updateConsumerAccount",
          summary: "Update a consumer account by subject ID",
          tags: ["Consumer Accounts"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("subjectId", "Account subject ID")],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Account updated", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/members": {
        get: {
          operationId: "listConsumerMembers",
          summary: "List organization members with profile names",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Members list", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
        post: {
          operationId: "addConsumerMember",
          summary: "Add or invite an organization member",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Member added", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/members/{subjectId}": {
        patch: {
          operationId: "updateConsumerMember",
          summary: "Update an organization member's profile, role, or access",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("subjectId", "Member subject ID")],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Member updated", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
        delete: {
          operationId: "removeConsumerMember",
          summary: "Remove a member from an organization",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("subjectId", "Member subject ID")],
          responses: {
            "200": jsonResponse("Member removed", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/product-members": {
        get: consumerProductReadOperation(
          "listConsumerProductMembers",
          "List active product members and pending invitations",
          "Product roster and supported product roles",
          "403",
        ),
        post: {
          operationId: "addConsumerProductMember",
          summary: "Add an existing account or invite a product member",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Existing product member added", "#/components/schemas/GenericJsonObject"),
            "201": jsonResponse("Product invitation created", "#/components/schemas/GenericJsonObject"),
            "403": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/product-members/access": {
        get: consumerProductReadOperation(
          "getConsumerProductManagementAccess",
          "Check the signed-in subject's product Owner/Admin level",
          "Product management access",
          "401",
        ),
      },
      "/api/auth/consumer/product-members/{subjectId}": {
        patch: {
          operationId: "updateConsumerProductMemberAccessRole",
          summary: "Change a member's product catalog role without changing their product-management level",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("subjectId", "Member subject ID")],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Product access role updated", "#/components/schemas/GenericJsonObject"),
            "403": ERROR_RESPONSE,
          },
        },
        delete: {
          operationId: "removeConsumerProductMember",
          summary: "Remove a member from a product while retaining their local app data",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("subjectId", "Member subject ID"),
            { name: "organizationId", in: "query", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": jsonResponse("Product membership removed", "#/components/schemas/GenericJsonObject"),
            "403": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/product-invitations/{invitationId}": {
        patch: {
          operationId: "updateConsumerProductInvitationRole",
          summary: "Change the System Concepts catalog role on a pending product invitation",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("invitationId", "Invitation ID")],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Invitation role updated", "#/components/schemas/GenericJsonObject"),
            "403": ERROR_RESPONSE,
          },
        },
        delete: {
          operationId: "cancelConsumerProductInvitation",
          summary: "Cancel a pending product invitation",
          tags: ["Consumer Members"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("invitationId", "Invitation ID"),
            { name: "organizationId", in: "query", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": jsonResponse("Product invitation cancelled", "#/components/schemas/GenericJsonObject"),
            "403": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/product-access": {
        get: {
          operationId: "getConsumerProductAccessForSubject",
          summary: "Check active membership and catalog role for a subject (server-to-server)",
          tags: ["Consumer Members"],
          security: CONSUMER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            { name: "organizationId", in: "query", required: true, schema: { type: "string", format: "uuid" } },
            { name: "subjectId", in: "query", required: true, schema: { type: "string", format: "uuid" } },
          ],
          responses: {
            "200": jsonResponse("Current product membership and role", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/integrations": {
        get: {
          operationId: "listConsumerIntegrations",
          summary: "List service principal integrations",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          responses: {
            "200": jsonResponse("Integrations list", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
        post: {
          operationId: "createConsumerIntegration",
          summary: "Create a service principal integration",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Integration created", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/integrations/{servicePrincipalId}": {
        patch: {
          operationId: "updateConsumerIntegration",
          summary: "Update a service principal integration",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("servicePrincipalId", "Service principal ID"),
          ],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "200": jsonResponse("Integration updated", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/integrations/{servicePrincipalId}/keys": {
        get: {
          operationId: "listConsumerIntegrationKeys",
          summary: "List API keys for a service principal",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("servicePrincipalId", "Service principal ID"),
          ],
          responses: {
            "200": jsonResponse("API keys list", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
        post: {
          operationId: "createConsumerIntegrationKey",
          summary: "Create an API key for a service principal",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("servicePrincipalId", "Service principal ID"),
          ],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("API key created", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/integrations/{servicePrincipalId}/keys/{apiKeyId}": {
        delete: {
          operationId: "revokeConsumerIntegrationKey",
          summary: "Revoke an API key for a service principal",
          tags: ["Consumer Integrations"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [
            TRACE_ID_PARAM_REF,
            pathParam("servicePrincipalId", "Service principal ID"),
            pathParam("apiKeyId", "API key ID"),
          ],
          responses: {
            "200": jsonResponse("API key revoked", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/projects": {
        post: {
          operationId: "createConsumerProject",
          summary: "Create a project resource",
          tags: ["Consumer Resources"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Project created", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/projects/{projectId}": {
        delete: {
          operationId: "deleteConsumerProject",
          summary: "Delete a project resource",
          tags: ["Consumer Resources"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("projectId", "Project ID")],
          responses: {
            "200": jsonResponse("Project deleted", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/workspaces": {
        post: {
          operationId: "createConsumerWorkspace",
          summary: "Create a workspace resource",
          tags: ["Consumer Resources"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF],
          requestBody: jsonBody("#/components/schemas/GenericJsonObject"),
          responses: {
            "201": jsonResponse("Workspace created", "#/components/schemas/GenericJsonObject"),
            "400": ERROR_RESPONSE,
          },
        },
      },
      "/api/auth/consumer/workspaces/{workspaceId}": {
        delete: {
          operationId: "deleteConsumerWorkspace",
          summary: "Delete a workspace resource",
          tags: ["Consumer Resources"],
          security: CONSUMER_AND_BEARER_SECURITY,
          parameters: [TRACE_ID_PARAM_REF, pathParam("workspaceId", "Workspace ID")],
          responses: {
            "200": jsonResponse("Workspace deleted", "#/components/schemas/GenericJsonObject"),
            "401": ERROR_RESPONSE,
          },
        },
      },
    }),
  };
}
