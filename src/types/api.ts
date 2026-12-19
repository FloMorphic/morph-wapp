/**
 * Wire types mirroring the FloMorphic `flomorphic-api` (morph-api) backend.
 * Kept 1:1 with the Go models so the API client is drop-in when a backend is
 * configured (see src/api). When no backend is set, the same shapes are
 * persisted locally (see src/lib/localStore.ts).
 */

/** Every response is wrapped in this envelope. `error` is null on success. */
export interface ApiEnvelope<T> {
  data: T
  error: unknown
}

/**
 * Page-based list payload:
 * `{ data: { list, total, page, per_page, total_pages } }`.
 * The backend counts matching rows in SQL, so the pager knows its bounds up front.
 */
export interface Page<T> {
  list: T[]
  total: number
  page: number
  per_page: number
  total_pages: number
}

export interface PaginationParams {
  /** 1-based page number. */
  page?: number
  per_page?: number
  search?: string
  /** Comma-separated match-ANY label filter (`/flow?tags=`). A row is kept when
   *  it carries at least one of them; empty or absent is the unfiltered list.
   *  Only the flow list honours it today. */
  tags?: string
}

/* ---- Vue Flow graph (the `view_flow` field, matches compilers/vueFlow) ---- */

export interface FlowNode<TData = Record<string, unknown>> {
  id: string
  type: string
  position: { x: number; y: number }
  data: TData
  [key: string]: unknown
}

export interface FlowEdge {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  type?: string
  data?: { tags?: string[]; [key: string]: unknown }
  [key: string]: unknown
}

export interface VueFlowGraph {
  nodes: FlowNode[]
  edges: FlowEdge[]
  position?: { x: number; y: number; zoom: number }
}

/* ---- Records ---- */

export interface FlowRecord {
  id: string
  title: string
  /** Free-form labels for grouping and filtering the flow list — what a
   *  consumer of this install (SurfStat's "run a flow on this row" picker above
   *  all) narrows by, so an operator sees the handful of flows their compliance
   *  framework installed rather than every flow on the canvas. Normalized by
   *  the backend: lower-case, de-duplicated, no commas. */
  tags?: string[]
  /** Flow-level, non-graph choices — today the entry form the flow asks to have
   *  filled in before it runs. Absent for a flow that asks for nothing. */
  preferences?: FlowPreferences
  /** The flow's plugin bill of materials — DERIVED, never sent: the backend
   *  recomputes it from the saved graph on every save and replaces whatever a
   *  client put here (see {@link FlowPlugin}). Absent for a flow whose wired-up
   *  nodes need no plugin. */
  plugins?: FlowPlugin[]
  createdAt: number
  updatedAt: number
  view_flow: VueFlowGraph
}

/**
 * One row of the flow list: a {@link FlowRecord} without its graph.
 *
 * `GET /flow` answers with these. The graph is the whole weight of a record —
 * a real flow's `view_flow` is tens of kilobytes — and the list draws none of
 * it, so the backend neither reads nor sends it per row; `nodeCount` is counted
 * in SQL for the badge, and the editor loads the graph of the one flow it opens
 * with `GET /flow/id/:id` (`flowsApi.get`). Anything that needs a listed flow's
 * graph — cloning it, reading its nodes — fetches that record first.
 */
export interface FlowSummary {
  id: string
  title: string
  tags?: string[]
  preferences?: FlowPreferences
  /** The plugins the flow runs through — the one thing about a flow's graph a
   *  list could not work out without loading every graph it shows, which is why
   *  the backend stores it beside the flow and sends it per row. */
  plugins?: FlowPlugin[]
  /** How many nodes the saved graph holds. 0 for a flow never drawn on. */
  nodeCount: number
  createdAt: number
  updatedAt: number
}

/**
 * One plugin a saved flow runs work through, and how — an entry of the flow's
 * plugin bill of materials (`plugins` on {@link FlowRecord} and
 * {@link FlowSummary}).
 *
 * A plugin-backed node is the one kind of node whose work happens outside the
 * backend: a process the operator has to have running for the flow to work.
 * That makes "which plugins does this flow need" a question asked away from the
 * canvas — by the flow list, by whatever installed the flow, by an operator
 * about to launch one — so the backend derives the answer from the graph on
 * every save and stores it beside the flow. It is never authored: a `plugins`
 * field a save sends is replaced by what the saved graph says, and only nodes
 * with at least one edge on them are counted (a plugin node sitting unwired on
 * the canvas cannot run, so nothing is to be installed for it).
 *
 * There is deliberately no display name: the palette row is the authority on
 * what a plugin is called and what icon it draws, and a name copied in at save
 * time is the one field that goes stale when a plugin is renamed. What
 * identifies the entry is {@link type} for a builtin and {@link pluginId} for
 * an imported plugin — or, while nothing binds it, its {@link actions}.
 */
export interface FlowPlugin {
  /** Which side the plugin comes from: `builtin` for the ones that ship with
   *  FloMorphic (the LLM, MCP, Cast, HTTP and AI-Decision nodes), `extension`
   *  for a plugin imported through the Extensions portal. */
  kind: ExtensionKind
  /** The node type behind the entry: the specific builtin kind (`llm`, `mcp`,
   *  `cast`, `http`, `ai-decision`) for a builtin, the generic `plugin` for an
   *  imported plugin's action node. Nodes saved under the retired `jev` type
   *  are reported as `ai-decision` — same plugin, former name. */
  type: ExtensionType
  /** The inflowv1 PLUGIN_ID the nodes are bound to. Empty/absent means they are
   *  NOT bound on this install — an imported flow whose plugin is missing here,
   *  or one whose action several local plugins serve — which is the most useful
   *  entry in the list, since it is what the operator has to install or pick. */
  pluginId?: string
  /** The plugin's action methods this flow calls, sorted and de-duplicated.
   *  They are the portable half of a plugin's identity (an `@actions` method
   *  name is the same on every install), so they label an entry with no
   *  `pluginId`. Absent for a builtin, whose action its type implies. */
  actions?: string[]
  /** How many of the flow's nodes this plugin serves. */
  nodeCount: number
}

/** A flow's preferences. One field today; an object so the next flow-level
 *  preference does not change the shape again. */
export interface FlowPreferences {
  entry?: FlowEntryForm
}

/**
 * The input a flow asks for before it runs.
 *
 * It replaces the pattern every non-trivial flow grew by hand — a JS node after
 * the start node whose only job was to put a fixed shape into the context. Here
 * it is declared once: a form any launcher renders, and a seed the backend
 * validates and writes itself.
 */
export interface FlowEntryForm {
  title?: string
  description?: string
  /**
   * The entry document. `schema` is written in either of two ways and
   * {@link isSchemaDocument} tells them apart: a JSON Schema (rendered by the
   * plugin form-builder, with its controls, defaults and validation) or a plain
   * JSON object of the values to seed (rendered as a flat key/value table and
   * seeded as written). `ui` is an optional JSON Forms UI schema for the first.
   */
  form: { schema?: Record<string, unknown>; ui?: Record<string, unknown> }
  /** The ONE context location the answers are written to — `$._entry` by
   *  default. A plain member path; nothing else in the context is touched. */
  target?: string
  /** What the fields start at: the schema's own defaults, or whatever already
   *  sits at `target` in the context this run goes against. */
  prefill?: 'default' | 'live'
  /** Refuses a launch that supplies nothing and finds nothing at the target. */
  required?: boolean
}

/** GET /flow/id/:id/entry — the entry form resolved for one launch. `entry` is
 *  null for a flow that declares none, which is a launcher's cue to run it the
 *  way it always did. */
export interface FlowEntryView {
  entry: FlowEntryForm | null
  target: string
  prefill: 'default' | 'live'
  values: Record<string, unknown>
  /** Where `values` came from: the schema alone, the live context, or neither. */
  source: 'default' | 'context' | 'none'
}

/** GET /flow/id/:id/compile — the inflow compiler's output for a saved flow: the
 * resolved start node and the map of lowered inflow nodes keyed by node id (each
 * an inflow primitive — void / code / contract / plugin / extrinsic / goto — with
 * its wiring). A debug view of what a canvas graph becomes on the engine; the
 * node shape is the engine's, so it is left opaque here. */
export interface CompiledFlow {
  startNodeId: string
  nodes: Record<string, unknown>
  /** Present when the compile was asked to validate (`?validate=true`). */
  validation?: FlowValidation
}

/**
 * One finding of the backend's graph check (flomorphic-api `inflow` package,
 * over inflow-fusion's depends guard).
 *
 * A save is never refused over one of these. A RUN is, for some of them: the
 * guard's whole-graph verdicts (`depend_*`, `node_unreachable`) are advice only,
 * because they reason about a single traversal from the flow's start node while a
 * run may enter anywhere (a resumed human task picks up mid-graph, on several
 * nodes at once) — but a node that did not lower (`node_build_failed`,
 * `plugin_account_unresolved`, `start_node_missing`) leaves the engine with no
 * graph to run, so the flow stays saved and unrunnable until it is fixed.
 *
 * Either way they point an author at the exact canvas objects to change, which is
 * why every issue carries `nodeId` and, where the fix is a rewire, `edgeId` plus
 * the ids that edge may legally point at instead.
 */
export interface FlowValidationIssue {
  /** `depend_deadlock`, `depend_self`, `node_unreachable`, `node_build_failed`, … */
  code: string
  severity: 'error' | 'warning'
  /** The node the finding sits on — the one to select on the canvas. */
  nodeId?: string
  /** The offending entry of that node's blocking input, for the `depend_*` family. */
  dependsOn?: string
  /** The edge to re-point, when there is one. */
  edgeId?: string
  message: string
  /** A human-readable fix, written to be shown as-is. */
  suggestion?: string
  /** Node ids the offending edge may target instead. */
  suggestedTargets?: string[]
}

/** The graph check as a whole: what `POST /flow` returns with a saved record and
 *  what `GET /flow/id/:id/compile?validate=true` returns beside the nodes. */
export interface FlowValidation {
  /** False when at least one error-severity issue was found. The flow is saved
   *  either way; whether it can still run depends on which errors they are —
   *  see {@link FlowValidationIssue}. */
  ok: boolean
  startNodeId?: string
  issues: FlowValidationIssue[]
  errorCount: number
  warningCount: number
}

/** The record as `POST /flow` answers it: the saved flow plus the check the save
 *  ran over it. `validation` is absent in local (no-backend) mode, where there is
 *  no compiler to run. */
export type SavedFlow = FlowRecord & { validation?: FlowValidation }

/* ---- Palette extensions / node registry (backed by `/extension`) ----
 * Every row is one node in the canvas palette. `kind` separates admin-managed
 * builtins (seeded on first run; UI hard-coded in the front end) from
 * user-imported inflowv1 plugins (`extension`, whose settings form and actions
 * are fetched live over NATS via `pluginId`). This is NOT the ProjectExtension
 * repo-clone flow below — it is the node definition the palette lists.
 */
export type ExtensionKind = 'builtin' | 'extension'

/** The palette node type a stored extension carries. For user `extension` nodes
 * this is one of the two outward-facing execution generics (`plugin` /
 * `extrinsic`). For `builtin` nodes it is one of FloMorphic's 10 morphic types,
 * each of which the backend compiler lowers to an inflow primitive at compile
 * time (see inflow/compiler.go's NodeBuilder). */
export type ExtensionType =
  | 'plugin'
  | 'extrinsic'
  // FloMorphic builtin morphic types
  | 'startNode'
  | 'goto'
  | 'hitl'
  | 'docstore'
  | 'vecstore'
  | 'promissall'
  | 'llm'
  | 'mcp'
  | 'rule'
  | 'js'
  | 'opa'
  | 'until'
  | 'cast'
  | 'http'
  | 'ai-decision'
  /** The AI-Decision node's former name, kept so flows and extension rows saved
   *  under it still resolve (see nodeCatalog's LEGACY_TYPES). */
  | 'jev'

export interface ExtensionIcon {
  class: string
  name: string
  meta?: Record<string, unknown>
}

export interface FormParameters {
  schema: Record<string, unknown>
  ui: Record<string, unknown>
  renderer?: string | Record<string, unknown> | null
}

export interface ExtensionBind {
  topic_key: string
  values: Record<string, string>
}

export interface ExtensionRecord {
  id: string
  kind: ExtensionKind
  type: ExtensionType
  name: string
  description: string
  /** inflowv1 PLUGIN_ID. For user `extension` nodes it identifies the imported
   * plugin; for the plugin-backed builtins (llm / mcp / cast) it is a value
   * hard-coded in the server seed. Used to build `inflow.v1.<pluginId>.…`
   * subjects and to mint the plugin's runtime credential. Empty for the
   * non-plugin builtins. */
  pluginId: string
  icon: ExtensionIcon
  params: FormParameters
  bindTo: ExtensionBind
  /** How the user runs the plugin behind this row (source + env). Absent on
   * builtins and on rows registered without a repository. */
  install?: InstallSpec
  /** For a row synced from a plugin's `@actions`: the one method this palette
   * entry runs (a Jira plugin contributes an "add task" node, an "update task"
   * node, …). Empty on a plugin's own registration row and on builtins. It
   * compiles to the plugin node's `request`. */
  action?: string
  /** The registration row a synced action row came from. */
  parentId?: string
  /** Optional static branch declaration synced from the plugin's `@actions`
   * (SDK Action.Outbound). Each entry renders as an output port on the canvas
   * node, and edges drawn from it inherit the port's tags — which the plugin
   * fires at runtime (`next_tags`) to route the flow. Absent/empty means the
   * node keeps its single default source handle. Only user `extension` nodes
   * carry this; builtin node UIs are hard-coded. */
  outbound?: OutboundPort[]
  /** Free-form tags synced from the plugin's `@actions` (SDK Action.Tags). May
   * be null. `tags.class` groups the actions of a multi-service plugin by the
   * service they belong to (see {@link ExtensionTags}). */
  tags?: ExtensionTags | null
  createdAt: number
  updatedAt: number
}

/** Free-form tags a plugin stamps on an action (SDK Action.Tags). May be null.
 *  `class` buckets the actions of a multi-service plugin by the service they
 *  belong to — a `google-oc` plugin exposes Sheets / Drive / Docs actions under
 *  one plugin id, each tagged with its `class` (`sheet`, `drive`, `doc`, …) so a
 *  palette can present the services as separate sections. Other keys are passed
 *  through untouched. */
export interface ExtensionTags {
  class?: string
  [key: string]: unknown
}

/** One declared branch of a plugin action (SDK OutboundPort). `title` labels the
 * port, `description` explains the branch, and `tags` are stamped onto every
 * edge drawn from it — the tags the plugin names in `next_tags` to fire it. */
export interface OutboundPort {
  title: string
  tags: string[]
  description?: string
}

/* ---- inflowv1 descriptors (read live from a running plugin) ----
 * Mirrors of the plugin SDK's wire shapes. Fetched through the backend's NATS
 * proxy; only what `sync` derives from `@actions` is ever stored.
 */

/** A plugin's form descriptor. `jsonschema` / `jsonui` are JSON documents
 * carried as *strings* — that is the SDK's format on the wire. */
export interface PluginFormBuilder {
  submit_to?: string
  jsonui?: string
  jsonschema?: string
  /**
   * Which engine should draw this form (`sdkv1.FormBuilder.Renderer`).
   *
   * Absent — as in every plugin that predates it — this reads as `jsonforms`
   * and the drawer renders the schema as it always has. A plugin whose dialog
   * is not expressible as a schema may instead name a code renderer and ship a
   * module, which `@inflowenger/plugin-sandbox` runs in a Worker or a
   * null-origin frame. Carried through untouched; the sandbox package parses
   * and defaults it.
   */
  renderer?: string | Record<string, unknown> | null
}

/** `@intro` — who the plugin is, plus the settings it needs before any action
 * runs. That settings form is the plugin's onboarding: the portal renders it
 * into a reusable settings profile. */
export interface PluginIntro {
  name?: string
  author?: string
  version?: string
  settings?: PluginFormBuilder
  /** Optional Markdown help doc the plugin ships (SDK's `PluginIntro.Manual`).
   * Rendered on the extension card's Manual panel; a fenced ```inflow-meta block
   * (body = a meta method name) becomes a Run button that calls that meta live
   * (see lib/manualMarkdown + plugin/PluginManual). */
  manual?: string
}

/** One entry of `@actions` — a method the plugin exposes, with the label/icon a
 * palette needs and the form its parameters are collected through. */
export interface PluginAction {
  method: string
  title?: string
  description?: string
  icon?: { ref?: string; icon?: string }
  form?: PluginFormBuilder
  /** Free-form tags; `tags.class` buckets a multi-service plugin's actions by
   * service (see {@link ExtensionTags}). May be null. */
  tags?: ExtensionTags | null
}

/** POST /extension/id/:id/sync — what re-reading a plugin's descriptors did to
 * its palette rows. Derived rows are replaced, never merged, so `removed` is the
 * previous set and `added` the live one. */
export interface SyncResult {
  intro: PluginIntro
  actions: PluginAction[]
  added: number
  removed: number
  pluginId: string
}

/** One extra environment entry a plugin needs beyond the three the inflowv1 SDK
 * requires (PLUGIN_ID / INFRA_URL / INFRA_CRED) — an upstream API key, an
 * endpoint, a mode flag. */
export interface EnvVar {
  key: string
  value: string
}

/** How the generated installer builds and starts a plugin. `auto` detects it
 * from the checkout (go.mod → go, package.json → node, Dockerfile → docker). */
export type InstallRuntime = 'auto' | 'go' | 'node' | 'docker'

/** The "how do I run this plugin" half of an extension row. Every field is
 * optional: a plugin the user already has on disk only needs the env half. */
export interface InstallSpec {
  /** Git remote to clone. Empty ⇒ the user brings their own checkout. */
  repo: string
  /** Branch / tag / commit; empty ⇒ the remote's head. */
  ref: string
  /** Path inside the repo holding the plugin module, for multi-plugin repos. */
  subdir: string
  runtime: InstallRuntime
  /** Dotenv filename the plugin reads (SDK convention: `.env.inflow`). */
  envFile: string
  /** Plugin-specific variables written alongside the minted credential. */
  env: EnvVar[]
}

/** GET /extension/id/:id/env — the dotenv for a plugin the user already has
 * checked out. Carries a freshly minted, plugin-scoped credential. */
export interface PluginEnvResponse {
  env: string
  envFile: string
  cred: string
  pluginId: string
}

/** One platform's way to get a plugin running: the one-liner to paste, the script
 * it fetches, and the lifecycle helper that script drops next to the plugin.
 * `command`/`script` are secret-bearing; `control` is not. */
export interface InstallVariant {
  command: string
  scriptUrl: string
  script: string
  control: string
  controlFile: string
}

/** GET /extension/id/:id/install — everything needed to install and start a
 * plugin from source: the one-liner to paste, the script it pipes into bash,
 * and the env that script writes. Secret-bearing (the env holds the cred).
 *
 * The top-level fields are the POSIX (bash) ones; `windows` is the same offer as
 * a PowerShell pair. A plugin is a process the user runs — go build, npm start or
 * docker — so on Windows that is native PowerShell, not WSL. The dotenv is the
 * same either way. */
export interface InstallInfo {
  /** `curl -fsSL <scriptUrl> | bash -s -- <dir>` */
  command: string
  scriptUrl: string
  script: string
  env: string
  envFile: string
  dir: string
  pluginId: string
  /** The lifecycle script the installer writes beside the plugin. */
  control?: string
  controlFile?: string
  /** The PowerShell equivalent; absent when there is no source to install from. */
  windows?: InstallVariant
}

/** How broad a minted plugin credential is: `multi` grants an open account
 * credential, `strict` scopes it to the one plugin's inflowv1 subjects. */
export type PluginCredAccess = 'multi' | 'strict'

/** POST /extension/plugin/cred — request a runtime credential for a plugin.
 * `strict` access requires `pluginId` (the credential is scoped to it); `multi`
 * access is account-wide and only requires `name`. */
export interface PluginCredRequest {
  pluginId?: string
  name?: string
  access?: PluginCredAccess
  spaceId?: string
}

/** The minted credential and a ready-to-use env block for running the plugin. */
export interface PluginCredResponse {
  cred: string
  env: string
}

/* ---- Connect: OpenConnector (oomol) integration ---- */

/** One configured OpenConnector gateway — hosted oomol or a self-hosted
 * instance. The raw `token` is write-only: it is sent on create/update but never
 * returned; reads carry `tokenSet` + a masked `tokenPreview` instead. */
export interface ConnectConnection {
  id: string
  label: string
  baseUrl: string
  /** Runtime token (`oct_…`) for `/v1` execution — send on upsert; omit on
   *  update to keep the stored one. */
  token?: string
  /** Admin token for `/api` management (browse/connect apps). Self-hosted only —
   *  the operator's OOMOL_CONNECT_ADMIN_TOKEN. Empty for hosted oomol. */
  adminToken?: string
  /** Read-only: a runtime token is stored. */
  tokenSet?: boolean
  /** Read-only: masked tail of the stored runtime token (e.g. "…a1b2"). */
  tokenPreview?: string
  /** Read-only: an admin token is stored. */
  adminTokenSet?: boolean
  /** Read-only: masked tail of the stored admin token. */
  adminTokenPreview?: string
  /** Free-form endpoint flavour, for display: 'hosted' | 'selfhosted'. */
  kind?: string
  isDefault?: boolean
  createdAt?: number
  updatedAt?: number
}

/** POST /connect/connections/test result — a reachability/token probe. */
export interface ConnectProbeResult {
  ok: boolean
  baseUrl: string
  /** The admin token reached the management surface (`/api`). */
  adminOk?: boolean
  /** The runtime token reached the execution surface (`/v1`). */
  runtimeOk?: boolean
}

/** Connection params an MCP node uses to reach its MCP server. Carried into the
 * plugin body at compile time (url / transport / auth) and also POSTed to the
 * "list tools" meta method so the plugin can connect and enumerate tools. */
export interface McpConnection {
  url: string
  /** Wire transport: 'streamable-http' | 'sse' | 'stdio' | 'websocket'. */
  transport?: string
  /** Auth material (bearer token / header value), if the server needs it. */
  auth?: string
}

/** One tool advertised by an MCP server, returned by the "list tools" meta
 * method. `name` is the tool id the model calls (and the outbound-port route
 * tag); `description` tells the model when to call it; `inputSchema` is the
 * tool's JSON-schema arguments (kept for reference / future arg forms). */
export interface McpTool {
  name: string
  title?: string
  description?: string
  inputSchema?: Record<string, unknown>
}

export type ContextChangeType = 'flow' | 'manual'

export interface ContextRecord {
  id: string
  title: string
  context: string
  header: Record<string, unknown>
  updatedBy: { by: ContextChangeType; address: string }
  createdAt: number
  updatedAt: number
}

/** POST /ps — start a process instance. */
export interface ProcessRequestInput {
  flowId: string
  contextId: string
}

/* ---- Process runs (FloMorphic-specific) ----
 * A Process is one execution of a workflow on the inflow engine. Rows are
 * written by the backend when a process request is sent and closed out from the
 * engine's `proc.finish` event — the UI does not create them directly (it
 * launches via POST /process, then reads / stops). Backed by `/process`.
 *
 * Identity is `indexId`, an auto-increment integer echoed into the engine
 * request meta, so a run is addressable independently of its `pid` (a single
 * `pid` can back several rows — a human-in-the-loop pause finishes one row as
 * `waiting` and the answer starts a fresh row that resumes the same `pid`).
 *
 *   scheduled → recorded, waiting to reach its launch time (not yet dispatched)
 *   running   → dispatched, the engine is executing it
 *   waiting   → parked mid-run (e.g. a human-in-the-loop step)
 *   finished  → ran to completion
 *   stopped   → cancelled by a user or a timeout
 *   failed    → aborted on an error (`error` is set)
 */
export type ProcessStatus = 'scheduled' | 'running' | 'waiting' | 'finished' | 'stopped' | 'failed'

/* ---- Run error ledger (the engine's `_errors` header slot) ----
 * Every error one run recorded, stamped into the context document's header by
 * the engine (fractal-core errstamp.go) and lifted onto that run's process row
 * by the backend. A flow does not stop for a node error — the node reports it
 * and the run carries on — so this is the record of what a run hit, not a cause
 * of death: a run that hit several can still finish `finished`.
 */

/** Whose error a recorded one was. `node` is the flow author's own — their js or
 * rego, the node data they wrote, something their node called that did not
 * deliver — and is what they can act on. `system` is the platform's: infra that
 * would not answer, a reply that would not marshal. Nothing in the flow caused
 * it and nothing in the flow mends it. */
export type RunErrorKind = 'node' | 'system'

/** One entry of the ledger (fractal-core `models.NodeError`). */
export interface RunErrorItem {
  ts: number
  kind: RunErrorKind
  /** The flow the error was raised in — a run that went through a GoTo has
   *  entries from more than one. */
  flow: string
  node: string
  /** The actor that raised it — `rt` / `js` / `rego` / `plugin:<title>` — the
   *  same vocabulary a log event's `src` uses, so an entry joins onto the run's
   *  event stream. */
  src: string
  /** Engine status code (fractal `StatusFractal`). */
  code: number
  msg: string
  /** JSON path the failure happened on. Set only for a node running over a
   *  fan-out, where the node id alone does not place it. */
  loc?: string
}

/** The `_errors` slot for one run. `count` is the true total and `items` may be
 * shorter: the header rides inside the context document, which has a publish
 * limit, so a cascading run's entries are capped — the ones kept are the
 * earliest, which is where the cause of a cascade is. */
export interface RunErrors {
  pid: string
  count: number
  items: RunErrorItem[]
}

export interface Process {
  /** Auto-increment integer identity (the "indexId"). */
  indexId: number
  /** Engine process uuid — not unique across rows (see the type doc). */
  pid: string
  /** Correlation id shared by every run of one logical workflow instance: a run
   *  and every run that resumes it after a Human-in-the-Loop park carry the same
   *  instanceId (the first run's pid), while each keeps its own pid. */
  instanceId?: string
  flowId: string
  contextId: string
  startNodeId: string
  status: ProcessStatus
  resourceUrl?: string
  /** The ProcessRequest snapshot sent to the engine. */
  request?: Record<string, unknown>
  /** Backend-only object kept alongside the run (e.g. parked next-node list). */
  meta?: Record<string, unknown>
  /** Everything that went wrong during this run, kept per-pid (not on the shared
   *  context row, which overlapping runs clobber). It is how a caller who was not
   *  watching the event stream learns what a run actually did — without it a row
   *  that hit five node errors and still completed reads exactly like a clean
   *  one. Absent for a run that hit nothing. */
  errors?: RunErrors
  error?: string
  /** Epoch millis a scheduled run should launch at; 0 for an immediate run. */
  scheduledAt: number
  startedAt: number
  finishedAt: number
  durationMs: number
  createdAt: number
  updatedAt: number
}

/** POST /process body — launch a workflow run. The engine request meta is
 * assembled server-side (its indexId is only known after the row is inserted),
 * so it is intentionally absent here. */
export interface StartProcessInput {
  flowId: string
  contextId: string
  startNodeId?: string
  meta?: Record<string, unknown>
  /** Values for the flow's entry form (see {@link FlowEntryView}). The backend
   *  validates them against the flow's own schema and seeds them into the one
   *  context location the entry names before dispatching the run. */
  entry?: Record<string, unknown>
  scheduledAt?: number
  /** Engine run settings (proc timeout, node-traversal limit, fallback request
   * timeout). Omitted or zero fields keep the engine defaults, so only what the
   * user changed need be sent. See {@link ProcessRunSettings}. */
  settings?: ProcessRunSettings
}

/** Caller-tunable engine run settings sent with a launch. Each is an override of
 * the engine default (proc_timeout 3h, proc_node_limit 500, svc_req_timeout 5s,
 * stop_on_error false); a 0/false/absent field leaves that default in place. */
export interface ProcessRunSettings {
  /** Process execute timeout, in seconds (`proc_timeout`). */
  executeTimeoutSec?: number
  /** Max node visits before the run is stopped (`proc_node_limit`). */
  processNodeLimit?: number
  /**
   * Bound on ONE extrinsic / svc call (`svc_req_timeout`). Backend-owned: this
   * app never sends it and exposes no field for it. uint8 on the engine.
   */
  requestTimeoutSec?: number
  /** Halt the run at the first node error instead of carrying on down the flow
   * (`stop_on_error`). The engine carries on by default, so only `true` is an
   * override. */
  stopOnError?: boolean
}

/* ---- Node settings profiles (FloMorphic-specific) ----
 * A reusable, named key/value config bound to a node — identified by
 * `nodeUniqId`, the node kind / plugin identity shared by every instance of that
 * node (all `llm` nodes, or all instances of one bound plugin). A node may own
 * several profiles (e.g. a distinct URL + token per environment); a canvas node
 * instance references one by id via its `data.settingsId`. `settings` is a
 * free-form key/value object (access token, provider, endpoints, …). Backed by
 * `/settings`.
 */
export interface NodeSetting {
  id: string
  /** The node kind / plugin identity this profile is bound to. */
  nodeUniqId: string
  /** The node's kind (e.g. "llm", "plugin", "http"). Set by the frontend from
   * the node being edited — not entered by the user — so the profile records
   * what kind of node it belongs to (nodeUniqId identifies which one). */
  nodeType: string
  /** Profile name shown in the selector (e.g. "OpenAI prod"). */
  title: string
  settings: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

/* ---- Memory stores (FloMorphic-specific) ----
 * Named, reusable stores referenced by the Memory node in a workflow. Two
 * shapes with different config: a Vector store (needs an embedding model +
 * token) and a Document store (needs a table/column schema).
 */
export type MemoryType = 'vector' | 'document'

export type VectorMetric = 'cosine' | 'dot' | 'euclidean'

export interface VectorMemoryConfig {
  /** Embedding provider, e.g. 'openai', 'anthropic', 'inflow', 'local'. */
  provider: string
  /** Embedding model, e.g. 'text-embedding-3-small'. */
  embeddingModel: string
  /** API token / key for the embedding model. */
  token: string
  dimensions: number
  metric: VectorMetric
  namespace: string
}

export type ColumnType = 'string' | 'text' | 'number' | 'boolean' | 'object' | 'array' | 'timestamp'

export interface TableColumn {
  name: string
  type: ColumnType
  /** Marks the primary key / lookup column. */
  primary?: boolean
}

export interface DocumentMemoryConfig {
  table: string
  columns: TableColumn[]
}

export interface MemoryStore {
  id: string
  name: string
  type: MemoryType
  description: string
  vector?: VectorMemoryConfig
  document?: DocumentMemoryConfig
  createdAt: number
  updatedAt: number
}

/* ---- Memory store records (data browser) ----
 * The rows a store actually holds, browsed by the store data view. A document
 * store exposes CRUD over DocumentRecord rows; a vector store exposes an
 * embed-backed similarity search (returning VectorMatch) plus insert. Backed by
 * the record endpoints under `/memory/:id`. Records only exist when a backend is
 * configured — there is no local fallback (they need a real SQL / vector index).
 */
export interface DocumentRecord {
  id: string
  /** The stored JSON document. Schema columns are a hint over these keys. */
  data: Record<string, unknown>
  createdAt: number
  updatedAt: number
}

/** One hit from a vector similarity search: the stored doc, its source text and
 *  metadata, the raw distance to the query vector (smaller is closer), and a
 *  normalized similarity score (higher is nearer) derived from that distance. */
export interface VectorMatch {
  docId: string
  content: string
  metadata?: Record<string, unknown>
  distance: number
  score: number
}

/* ---- Prompt templates (FloMorphic-specific) ----
 * A reusable prompt template referenced by AI nodes. `template` is the prompt
 * text with `{{variable}}` placeholders; `variables` documents those
 * placeholders; `tags` group templates for search. Backed by `/prompt`.
 */
export interface PromptVariable {
  name: string
  description?: string
  default?: string
  required?: boolean
}

export interface PromptTemplate {
  id: string
  title: string
  description: string
  template: string
  variables: PromptVariable[]
  tags: string[]
  createdAt: number
  updatedAt: number
}

/* ---- Human-in-the-Loop tasks (FloMorphic-specific) ----
 * A HumanTask is created by the backend `hitl` svc handler when a running
 * workflow reaches a `humanInLoop` node — never through the UI (there is no
 * create/upsert). The web app lists them, opens one as a chat-style
 * conversation, answers its questions, and closes it. Backed by `/hitl`.
 *
 *   open     → created, awaiting answers
 *   answered → every question answered; ready to close
 *   closed   → the person is done. For a `park` task this is what releases the
 *              flow: the backend starts a fresh run on the captured next nodes
 */
export type HumanTaskStatus = 'open' | 'answered' | 'closed'

/** One question put to the person during the session. Questions are raised in
 *  the conversation — worked out from the run's history against the node's
 *  prompt — not declared on the node, so a freshly recorded task has none. */
export interface HumanTaskQuestion {
  id: string
  text: string
  answer: string
  answeredAt: number
}

/** One turn of the free-form chat thread used to understand the task context.
 * The assistant reply is produced client-side; the backend only stores it. */
export interface HumanTaskMessage {
  id: string
  role: 'human' | 'assistant' | 'system'
  text: string
  at: number
}

/**
 * Someone a Telegram HITL session can be sent to: one chat the bound bot is known
 * to be able to reach.
 *
 * It exists because a Telegram bot cannot list its users — it only learns a chat
 * exists when someone interacts with it, and that arrives once on an update stream
 * that is consumed and expires. So the backend keeps a durable directory: the HITL
 * bridge records every chat it hears from, and the discover action sweeps whatever
 * is still pending into the same place. Scoped per (connection, alias).
 */
export interface TelegramRecipient {
  id: string
  connection: string
  alias: string
  /** What a node's binding stores and what Telegram is called with. */
  chatId: string
  /** private | group | supergroup | channel — whether this addresses a person or
   *  a room. */
  type: string
  title?: string
  username?: string
  firstName?: string
  lastName?: string
  /** When the bot last heard from this chat. The picker's sort order, and the
   *  honest answer to "is this still someone we can reach?". */
  lastSeenAt: number
  createdAt: number
  updatedAt: number
}

/**
 * The bound bot's webhook status.
 *
 * It matters for one reason: a bot with a webhook set cannot be polled. Telegram
 * treats webhook delivery and polling as mutually exclusive and returns nothing to
 * a poller — no error. Since polling is how the Telegram channel hears from people,
 * a webhook silently kills it, so an empty recipient sweep must be explained by
 * this before it is blamed on nobody having messaged the bot.
 */
export interface TelegramWebhookInfo {
  url: string
  pendingUpdateCount: number
  lastErrorMessage?: string
}

/** The bound bot's own profile. The handle is the part that matters at design
 *  time: a bot cannot message a stranger, so the one instruction to pass on is
 *  "message @thisbot first". */
export interface TelegramBotProfile {
  id: number
  isBot: boolean
  firstName: string
  username?: string
}

/**
 * A Telegram session's delivery binding, as the backend records it on the task.
 *
 * FloMorphic holds no bot token: the bot is an account connected in OpenConnector,
 * reached through a stored Connect connection, so the binding names a connection,
 * a bot alias and a chat. `cursor` / `opened` are the bridge's own state — the
 * update id it has consumed, and whether the bot has spoken yet.
 */
export interface HumanTaskTelegram {
  connection?: string
  alias?: string
  chatId?: string
  cursor?: number
  opened?: boolean
}

/** The outbound edge of the parked node, kept so the flow can resume from it. */
export interface HumanTaskNext {
  flowId: string
  nodeId: string
  tags: string[]
  active: number
}

export interface HumanTask {
  id: string
  title: string
  status: HumanTaskStatus
  /** Process instance the task belongs to. */
  pid: string
  flowId: string
  nodeId: string
  contextId: string
  /** How the node behaved when the run reached it — see lib/hitl's HitlMode. */
  mode?: 'park' | 'continue'
  /** Where the session is held. `direct` (the in-app chat) and `telegram` (the
   *  same conversation in a Telegram chat, delivered by the backend bridge
   *  through OpenConnector) are served end to end; `whatsapp` can be declared but
   *  has no bridge yet and such a task waits in the app. */
  channel?: 'direct' | 'telegram' | 'whatsapp'
  /** Set when `channel` is `telegram`: which bot delivers the session and where,
   *  plus the bridge's own cursor over that bot's updates. */
  telegram?: HumanTaskTelegram
  /** The conversation opener, ready to show. The node authors it with
   *  `{{$.path}}` variables and the runtime resolves them against the run's
   *  context before the svc handler records the task. */
  prompt?: string
  /** The node-settings profile id holding the conversation bot's LLM provider
   *  config (provider / model / token / base URL). The backend chat service reads
   *  the token from the settings store by this id, so it never rides on the task;
   *  in local mode the client resolves the profile the same way. */
  settingsId?: string
  /** The HITL node's result binding. Closing the task writes the conversation
   *  outcome into the run's context under `$.<key>`. */
  key?: string
  /** Raised during the session, not by the node. Empty on a fresh task. */
  questions: HumanTaskQuestion[]
  messages: HumanTaskMessage[]
  /** Scoped data snapshot recorded when the flow parked at this node. */
  data?: Record<string, unknown>
  /** The parked node's outbound edges — where a resumed run picks up. */
  nexts?: HumanTaskNext[]
  createdAt: number
  updatedAt: number
  closedAt: number
}

/* ---- Workflow triggers (FloMorphic-specific) ----
 * A Trigger is what starts a workflow from the outside — an inbound webhook or a
 * recurring schedule. It is a first-class resource, NOT part of the flow graph
 * (`view_flow`): the graph is an editable, exportable, AI-generated document, so
 * secrets (webhook signing keys), the public URL lifecycle, and delivery history
 * must live off it. Each trigger is bound to one flow and to the entry node it
 * launches (`startNodeId` — empty means the flow's own `startNode`), which is
 * exactly the `StartNodeIDs` the backend's StartWorkflow accepts. Surfaced in the
 * UI from the Start node's settings drawer, but stored/served under `/trigger`.
 *
 * Note the split from the run scheduler: the backend `Scheduler` fires a parked
 * process ONCE at its `scheduledAt` (the "Continue After" node). A ScheduleTrigger
 * is recurring — when due it starts a *fresh* run and re-arms for the next
 * occurrence — so it is a distinct concept, not a scheduled Process row.
 */
export type TriggerKind = 'webhook' | 'schedule'

/** How a fire obtains the process's context document. `existing` reuses one
 *  selected doc (the run mutates it in place); `new` mints a fresh context each
 *  fire (isolated runs, at the cost of extra rows). */
export type TriggerContextMode = 'existing' | 'new'

/** Fields shared by every trigger kind. */
export interface TriggerBase {
  id: string
  kind: TriggerKind
  /** The workflow this trigger launches. */
  flowId: string
  /** The entry node to launch at. Empty resolves the flow's `startNode` — the
   *  same semantics as StartWorkflow's `StartNodeIDs`. */
  startNodeId: string
  /** Human label shown in the drawer list (e.g. "GitHub push", "Nightly sync"). */
  title: string
  /** A disabled trigger is kept but never fires (webhook returns 404 / schedule
   *  does not arm). Lets a user pause a hook without losing its config + secret.
   *  A trigger can only be enabled once its run context resolves (an `existing`
   *  mode must name a doc). */
  enabled: boolean
  /** Where a fire's process context comes from. */
  contextMode: TriggerContextMode
  /** The selected context doc id, when `contextMode === 'existing'`. */
  contextId?: string
  /** Title for the context doc minted each fire, when `contextMode === 'new'`. */
  contextTitle?: string
  /** Optional engine run-setting overrides applied to each launched run — the
   *  same ones the manual Run dialog collects. Omitted/zero fields keep defaults. */
  settings?: ProcessRunSettings
  createdAt: number
  updatedAt: number
}

/** How an inbound webhook request is authenticated. Mirrors the auth methods of
 *  the reference gateway: no header (IP allow-list only), a static shared token,
 *  HTTP Basic, a verified JWT, or an HMAC body signature. */
export type WebhookAuthMethod = 'none' | 'static' | 'basic' | 'jwt' | 'hmac'

export type WebhookHashAlgo = 'sha256' | 'sha384' | 'sha512'
export type WebhookDigest = 'base64' | 'hex'

export interface WebhookAuth {
  method: WebhookAuthMethod
  /** Request header carrying the credential (e.g. `Authorization`, `X-Signature`).
   *  Unused for `none`. */
  headerKey?: string
  /** Regex whose last capture group extracts the token from the header value
   *  (e.g. `^Bearer (.+)$`, `^sha256=([a-f0-9]+)$`). Unused for `none` / `static`. */
  headerPattern?: string
  /** HMAC hash for `hmac`. */
  hashAlgo?: WebhookHashAlgo
  /** How the signature token is encoded, for `hmac`. */
  digest?: WebhookDigest
  /** Write-only. The shared secret / token / HMAC key / JWT verification key. Sent
   *  on save, never returned by a read — the backend redacts it and reports its
   *  presence via {@link WebhookTrigger.hasSecret}. Undefined on save leaves the
   *  stored secret unchanged. */
  secret?: string
}

export interface WebhookTrigger extends TriggerBase {
  kind: 'webhook'
  /** Path segment of the public ingress URL (`/hooks/:slug`). Backend-assigned if
   *  omitted on create; must be unique. */
  slug: string
  /** Allowed HTTP methods (upper-case). Empty = accept any method. */
  methods: string[]
  auth: WebhookAuth
  /** CIDR allow-list. Empty = no IP restriction (except `none` auth, which
   *  requires at least one entry — an unauthenticated open hook is refused). */
  whitelistIp: string[]
  /** Read-only, backend-populated: the fully-qualified public URL to POST to. */
  url?: string
  /** Read-only: whether a secret is stored (the secret itself is never returned). */
  hasSecret?: boolean
  /** Read-only: recent delivery attempts, newest first (bounded, e.g. last 10). */
  recentHits?: TriggerHit[]
}

/** One recorded webhook delivery — the run log a user sees under the hook. */
export interface TriggerHit {
  at: number
  /** HTTP status returned to the caller (200/202 accepted, 401/403 rejected). */
  status: number
  ip?: string
  method?: string
  /** Short outcome message ("OK", "signature mismatch", "ip not in whitelist"). */
  message?: string
}

/** A recurring schedule. The UI offers two friendly ways to express it — a raw
 *  cron string or a plain interval (every N minutes/hours/…) — but the server
 *  normalizes an interval into a cron expression so the scheduler has a single
 *  representation to arm on (`cronEffective`). */
export type ScheduleMode = 'cron' | 'interval'

export interface ScheduleTrigger extends TriggerBase {
  kind: 'schedule'
  mode: ScheduleMode
  /** Cron expression when `mode === 'cron'` (e.g. `0 9 * * 1-5`). */
  cron?: string
  /** Fixed period in seconds when `mode === 'interval'`. The backend converts it
   *  to a cron on save (see {@link cronEffective}). */
  intervalSec?: number
  /** IANA timezone the cron is evaluated in (e.g. `Europe/Berlin`). Empty = UTC. */
  timezone?: string
  /** Read-only, backend-computed: the single cron the scheduler actually runs —
   *  the given `cron`, or the one derived from `intervalSec`. Lets the UI show
   *  what an interval resolves to. */
  cronEffective?: string
  /** Read-only, backend-computed: epoch millis of the next fire. */
  nextAt?: number
  /** Read-only: epoch millis of the last fire, 0 if never. */
  lastAt?: number
}

export type Trigger = WebhookTrigger | ScheduleTrigger

// --- Inflow engine dispatch pool ---------------------------------------------

/** One engine instance in the inflow dispatch pool, as the settings dialog sees
 *  it. Runtime-only: the pool lives in the inflow-fusion SDK, not the database,
 *  so these rows are never persisted locally. The resource's bearer token is
 *  never sent to the client. */
export interface InflowResource {
  name: string
  url: string
  tags: string[]
  /** True for the single resource all dispatch is currently pinned to. */
  pinned: boolean
}

/** GET /resource — the live dispatch pool plus the name of the pinned resource
 *  (empty when dispatch round-robins across the whole pool). */
export interface InflowResourcePool {
  list: InflowResource[]
  pinned: string
}

// ---------------------------------------------------------------------------
// License (`/license`) — gate and notice cached by inflow-fusion from infra.
// ---------------------------------------------------------------------------

export type LicenseNoticeLevel = 'info' | 'warn' | 'error'

export interface LicenseWalletState {
  action: string
  product?: string
  prepaid: boolean
  metered: boolean
  budget: number
  credit: number
  consumed: number
  percent: number
  expire?: number
  exhausted: boolean
}

/** GET /license/gate — whether process engines may be dispatched right now. */
export interface LicenseGate {
  locked: boolean
  metered: boolean
  code?: string
  reason?: string
  products?: string[]
  action?: string
  budget: number
  credit: number
  consumed: number
  percent: number
  expire?: number
  prepaid?: boolean
  wallets?: LicenseWalletState[]
  upgrade?: string
}

/** GET /license/status — registration and issuer URLs from infra lcStatus. */
export interface LicenseStatus {
  licenceId?: string
  clientId?: string
  registered?: boolean
  cluster?: string
  issueUrl?: string
  registerPage?: string
}

/** GET /license/notice — the last user-facing license notice, or null. */
export interface LicenseNotice {
  code: string
  level: LicenseNoticeLevel
  title: string
  message: string
  products?: string[]
  gate: LicenseGate
  cluster: string
  created_at: number
}

/** Body of POST /resource — add one engine instance by hand. */
export interface AddInflowResourceInput {
  name?: string
  url: string
  /** Bearer secret for this resource; blank falls back to the infra bearer. */
  token?: string
  tags?: string[]
  /** "Use just this one" — tag the resource so all dispatch pins to it. */
  pin?: boolean
}

// ---------------------------------------------------------------------------
// Database selection (`/database`)
//
// Which database the backend persists to, and moving it to another one. SQLite
// is the default and is enough for a single-node install; a deployment that
// outgrows it points the backend at postgres from the settings panel instead of
// editing the environment and redeploying. Mirrors models/database.go.
// ---------------------------------------------------------------------------

/** A database to test or switch to. For `sqlite` the source is a file path, for
 *  `postgres` a connection URI (postgres://user:pass@host:5432/db) or a libpq
 *  key/value DSN. A blank driver means the default, sqlite. */
export interface DatabaseTarget {
  driver: string
  source: string
}

/** GET /database — the whole settings view of persistence: which database is
 *  live, where that selection came from, whether it is answering, and what else
 *  could be selected. */
export interface DatabaseState {
  driver: string
  /** The live source with any password masked — credentials are write-only, so
   *  switching to the same server again means retyping the URI. */
  source: string
  /** "panel" when the live selection was saved from here, "env" when it came
   *  from the backend's DB_DRIVER/DB_SOURCE. */
  origin: 'panel' | 'env' | string
  /** When the panel selection was saved (epoch ms); absent for "env". */
  updatedAt?: number
  /** The backends this build of the API can open. */
  drivers: string[]
  /** False when the instance cannot be repointed at run time (the endpoints
   *  then only report). */
  switchable: boolean
  connected: boolean
  latencyMs: number
  /** Why the live database is not answering, when it is not. */
  error?: string
  /** The sqlite file holding the vector indexes. Vector memory is sqlite-vec on
   *  every backend, so this stays a file path even on postgres; empty means
   *  vector memory is switched off. */
  vectorSource?: string
  /** Entities a non-sqlite deployment still serves from that sqlite file
   *  (the backend's DB_LOCAL_TABLES) — typically the credential-bearing ones. */
  localEntities?: string[]
  /** Every value `localEntities` accepts, for this panel to label. */
  entityKeys?: string[]
  /** Where a panel selection is persisted on the backend's disk. */
  configFile?: string
}

/** POST /database/test — what a probe of a candidate database found. A probe
 *  never creates application tables, so a failed test leaves the target
 *  untouched. `ok: false` is a complete answer, not a failed request. */
export interface DatabaseProbe {
  ok: boolean
  error?: string
  driver: string
  /** What answered ("PostgreSQL 16.2", a sqlite file). */
  server?: string
  /** Whether this connection may actually create objects — a read-only replica
   *  opens fine and then fails on the first save. */
  writable: boolean
  /** Whether vector memory will work after switching. */
  vector: boolean
  /** Human-readable findings to show verbatim. */
  notes?: string[]
}
