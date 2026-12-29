<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import type { GraphNode } from '@vue-flow/core'
import Icon from '@/components/ui/Icon.vue'
import Button from '@/components/ui/Button.vue'
import CodeEditor from '@/components/ui/CodeEditor.vue'
import JsonSchemaForm from '@/components/flow/JsonSchemaForm.vue'
import PluginForm from '@/components/plugin/PluginForm.vue'
import PromptImporter from '@/components/flow/PromptImporter.vue'
import PromptExpander from '@/components/flow/PromptExpander.vue'
import { flowsApi } from '@/api/flows'
import { nodeRegistryApi } from '@/api/nodeRegistry'
import { EXCEPTION_TAG, handlerName, decisionOptionTag, decisionQuestionRoutes } from '@/data/nodeCatalog'
import { normalizeJsReturn } from '@/lib/jsNodeCode'
import {
  toPluginForm,
  toStoredPluginForm,
  withSchemaDefaults,
  type PluginForm as PluginFormSpec,
} from '@/lib/pluginForm'
import { fetchPluginActions, type PluginActionEntry } from '@/lib/nodeExtRefs'
import { namespaceOf, type MissingPlugin } from '@/lib/exportFlow'
import type { FlowSummary, McpTool } from '@/types/api'

/**
 * Tailored configuration editor for the code / logic / LLM nodes, mirroring the
 * Inflowenger inspector's Code and Contract drawers:
 *
 *   js     → a JavaScript code editor.
 *   opa    → an OPA/Rego editor + result variable + criteria conditions.
 *   rule   → a Contract: JS or OPA code (+ result var / conditions) plus routed
 *            output handlers — each handler renders as an outbound port.
 *   llm    → prompt template + bound functions — each function renders as an
 *            outbound port the model can route through.
 *   ai-decision → subject template + injected evidence + typed questions —
 *            every option of a routed question renders as an outbound port the
 *            model's top answer fires.
 *
 * It edits the selected node's reactive `data` in place; the canvas (FlowNode)
 * re-derives its output ports from `data.handlers` / `data.functions` /
 * `data.questions` live.
 */
const props = defineProps<{ node: GraphNode }>()
const emit = defineEmits<{ (e: 'resolved'): void }>()
const router = useRouter()

function data(): Record<string, unknown> {
  return props.node.data as Record<string, unknown>
}

const type = computed(() => props.node.type)
const isCode = computed(() => ['js', 'opa', 'rule'].includes(type.value))
const isLlm = computed(() => type.value === 'llm')
// The node's kind was `jev` before it covered other System One models; a
// saved flow keeps the old type, so both open this editor.
const isDecision = computed(() => type.value === 'ai-decision' || type.value === 'jev')
const isMcp = computed(() => type.value === 'mcp')
const isGoto = computed(() => type.value === 'goto')
const isUntil = computed(() => type.value === 'until')
const isHttp = computed(() => type.value === 'http')

// ---- Imported plugin action ------------------------------------------------
// A plugin node has no fields of its own. The plugin is the authority on what
// its action needs, and it says so as a JSON Schema + JSON Forms UI schema on
// `<action>.@form` — so the drawer draws that document at runtime (see
// plugin/PluginForm) rather than any field list written here, and the values go
// straight into `body`, the shape the compiler ships to the plugin.
const isPluginAction = computed(() => type.value === 'plugin')

const pluginActionName = computed(() => String(data().action ?? ''))

/**
 * The form re-read live from the plugin when the drawer opened.
 *
 * The palette stamps a copy of the form onto the node at drag time, which is
 * what makes a dropped node self-contained — but that copy ages: a plugin that
 * has been redeployed since asks for different fields, and re-syncing it in
 * Extensions only rewrites the palette row, never the nodes already on a
 * canvas. So the drawer asks the plugin itself, and falls back to the stamped
 * copy when it cannot (no backend, plugin down) — a plugin being temporarily
 * unreachable must not make its nodes uneditable.
 */
const livePluginForm = ref<PluginFormSpec | null>(null)
const pluginFormStale = ref(false)

const pluginForm = computed<PluginFormSpec | null>(
  () => livePluginForm.value ?? toStoredPluginForm(data().form as { schema?: unknown; ui?: unknown; renderer?: unknown } | undefined),
)

const pluginHasFields = computed(() => !!pluginForm.value)

/** The settings profile the node resolved, passed to the form so an
 *  `x-inflow-ui` button has the credentials it needs to reach the service. */
const pluginSettings = computed(() => (data().settings as Record<string, unknown>) ?? {})

async function loadPluginForm() {
  livePluginForm.value = null
  pluginFormStale.value = false
  const extensionId = String(data().extensionId ?? '')
  const method = pluginActionName.value
  if (extensionId && method && nodeRegistryApi.isRemote()) {
    try {
      const live = toPluginForm(await nodeRegistryApi.actionForm(extensionId, method))
      if (live) {
        livePluginForm.value = live
        // Keep the node's copy in step, so the next open (and an offline one)
        // starts from what the plugin last said.
        data().form = { schema: live.schema, ui: live.uischema ?? {}, renderer: live.renderer }
      }
    } catch {
      // Down, or no runtime. The stamped copy still renders; say it may be old.
      pluginFormStale.value = true
    }
  }
  // Materialise the schema's defaults. JSON Forms only applies a default once
  // its control is touched, so without this the node would ship without values
  // the form visibly shows — and a plugin's defaults are meaningful.
  if (pluginForm.value) pluginBody.value = withSchemaDefaults(pluginForm.value.schema, pluginBody.value)
}

// ---- Unrecognized plugin ---------------------------------------------------
// A plugin node is "unrecognized" here when no installed plugin binds it: its
// action isn't served by any local plugin (needs installing) or it is, but this
// node was imported before the plugin existed and never got stamped (needs
// connecting). Either way the node can't run until it resolves — the drawer
// offers the file's repo to install, or a pick of a plugin already installed.

/** Every action row this install exposes, to find who provides this node's action. */
const localPluginActions = ref<PluginActionEntry[]>([])
const candidatesLoaded = ref(false)
async function loadPluginCandidates() {
  candidatesLoaded.value = false
  localPluginActions.value = await fetchPluginActions().catch(() => [])
  candidatesLoaded.value = true
}

/** The plugin(s) already installed here that expose this node's action. */
const actionProviders = computed(() =>
  pluginActionName.value
    ? localPluginActions.value.filter((a) => a.action === pluginActionName.value)
    : [],
)

/** Bound = this node names a live local plugin that serves its action. */
const isBound = computed(() => {
  const pluginId = String(data().pluginId ?? '').trim()
  const extensionId = String(data().extensionId ?? '').trim()
  return !!extensionId && actionProviders.value.some((a) => a.pluginId === pluginId)
})

/** Show the helper whenever a real action node is not bound to a local plugin —
 *  held until the local action list has loaded so a bound node doesn't flash it. */
const isUnrecognized = computed(
  () => isPluginAction.value && !!pluginActionName.value && candidatesLoaded.value && !isBound.value,
)

/**
 * True when the node was installed with its plugin choice deliberately
 * withheld (`bindPlugin: "manual"`) — an installer (SurfStat installing a
 * framework, Venapce installing an operation) that knew several local plugins
 * serve this action and would not guess which one the flow meant. The pick
 * below is then the point of the node's state, not a symptom of something
 * uninstalled, so the helper says so instead of "nothing provides this yet".
 */
const withheldPlugin = computed(() => String(data().bindPlugin ?? '').trim() === 'manual')

/** Name + repo the file recorded for the missing plugin (display only). */
const missingPlugin = computed<MissingPlugin | null>(() => {
  const m = data().missingPlugin
  return m && typeof m === 'object' ? (m as MissingPlugin) : null
})
const missingName = computed(() => missingPlugin.value?.name || namespaceOf(pluginActionName.value) || 'this plugin')

/** Bind this node to an installed plugin the user picked, then cascade the rest. */
function selectProvider(pluginId: string) {
  data().pluginId = pluginId
  // The canvas re-stamps this node (exact pluginId + action) and every sibling
  // using the same plugin; the extensionId watch below reloads the form after.
  emit('resolved')
}

/** Hand the file's repo to the Extensions add-from-repo flow (prefilled). */
function installFromRepo() {
  const m = missingPlugin.value
  void router.push({
    name: 'extensions',
    query: {
      ...(m?.repo ? { repo: m.repo } : {}),
      ...(m?.name ? { name: m.name } : {}),
      ...(m?.ref ? { ref: m.ref } : {}),
      ...(m?.subdir ? { subdir: m.subdir } : {}),
    },
  })
}

/** The collected values. Bound straight to `data.body`, created on first edit
 *  so a node dropped and never opened stays as the palette made it. */
const pluginBody = computed<Record<string, unknown>>({
  get: () => (data().body as Record<string, unknown>) ?? {},
  set: (v) => {
    data().body = v ?? {}
  },
})
const showLangToggle = computed(() => type.value === 'rule')
const lang = computed<string>({
  get: () => {
    if (type.value === 'js') return 'js'
    if (type.value === 'opa') return 'opa'
    return (data().lang as string) || 'js'
  },
  set: (v) => {
    data().lang = v
  },
})
const showResultVar = computed(() => lang.value === 'opa')
const showConditions = computed(() => type.value === 'opa' || type.value === 'rule')
const showHandlers = computed(() => type.value === 'rule')

// ---- Conditions ({ key, value }[]) ----------------------------------------
interface Condition {
  key: string
  value: string
}
function conditions(): Condition[] {
  if (!Array.isArray(data().conditions)) data().conditions = []
  return data().conditions as Condition[]
}
function addCondition() {
  conditions().push({ key: '', value: '' })
}
function removeCondition(i: number) {
  conditions().splice(i, 1)
}

// ---- Handlers ({ id, name, title, color, tags[] }[]) — routed output ports ---
// Same split as an LLM function, minus the description: `name` is the branch's
// route tag — the contract fires it and only edges carrying it continue — and
// `title` is the label its port card shows. `tags` is the shape the engine and
// the compiler read, so every name edit mirrors into it.
interface Handler {
  id: string
  name?: string
  title?: string
  tags: string[]
  color: string
}
const HANDLER_COLORS = ['#8b2fe0', '#16a34a', '#d97706', '#e11d48', '#0ea5e9', '#64748b']
function handlers(): Handler[] {
  if (!Array.isArray(data().handlers)) data().handlers = []
  return data().handlers as Handler[]
}
function addHandler() {
  const color = HANDLER_COLORS[handlers().length % HANDLER_COLORS.length]
  handlers().push({ id: `h-${Date.now()}`, name: '', title: '', tags: [], color })
}
function removeHandler(i: number) {
  handlers().splice(i, 1)
}
/** A handler saved before it had a name shows its stored tag in the name box. */
function handlerNameOf(h: Handler): string {
  return handlerName(h as unknown as Record<string, unknown>)
}
function setHandlerName(h: Handler, raw: string) {
  const name = raw.trim()
  h.name = raw
  // Keep the wire field in lockstep: one branch fires one tag. Editing the name
  // of a legacy multi-tag handler collapses it to that single tag — which is
  // what the port then stamps on its edges (see handlerTags in nodeCatalog).
  h.tags = name ? [name] : []
}

// ---- LLM functions ({ id, name, title, description, params, parameters }[]) —
// routed output ports.
// `name` is the tool name AND the outbound-port route tag; `description` is the
// model-facing text that tells the LLM when to call it (required — the model
// picks tools by their description); `title` is a canvas display label only.
//
// A function may also declare the ARGUMENTS the model has to fill in when it
// calls it. They are edited as flat rows (`params`) and mirrored into
// `parameters` — the JSON Schema the wire contract actually carries: the
// compiler ships `parameters` to the plugin, which forwards it to the provider
// as the tool's parameter schema, and drops every other row field. A function
// with no rows leaves `parameters` unset and the plugin sends an empty-object
// schema, i.e. a no-argument tool. The arguments the model fills in come back on
// the node output under `tool_calls[].arguments`.
type ParamType = 'string' | 'number' | 'integer' | 'boolean' | 'string[]' | 'object'
const PARAM_TYPES: ParamType[] = ['string', 'number', 'integer', 'boolean', 'string[]', 'object']

/** One argument row of a bound function — a flat property of its schema. */
interface ParamRow {
  id: string
  name: string
  type: ParamType
  description: string
  required: boolean
  /** `string` type only: comma-separated allowed values → the schema's `enum`. */
  options: string
}
interface Fn {
  id: string
  name: string
  title: string
  description: string
  /** Editable argument rows — the source `parameters` is rebuilt from on each edit. */
  params?: ParamRow[]
  /** JSON Schema of the call arguments (built from `params`). */
  parameters?: Record<string, unknown>
  // MCP tools carry their JSON-schema arguments so 'tool' mode can build the
  // call_tool argument dialog; hand-declared LLM functions leave it undefined.
  inputSchema?: Record<string, unknown>
}
function functions(): Fn[] {
  if (!Array.isArray(data().functions)) data().functions = []
  return data().functions as Fn[]
}

/** Every tool the server advertised at the last load — what the drawer lists and ticks. */
function mcpCatalog(): Fn[] {
  if (!Array.isArray(data().mcpToolCatalog)) data().mcpToolCatalog = []
  const cat = data().mcpToolCatalog as Fn[]
  return cat.length ? cat : functions()
}

/** Whether `name` is in the bound whitelist. */
function isToolBound(name: string): boolean {
  return functions().some((f) => f.name === name)
}

/** Tick/untick one tool. An empty selection means "bind everything" to the plugin. */
function toggleTool(name: string): void {
  const fns = functions()
  const at = fns.findIndex((f) => f.name === name)
  if (at >= 0) {
    fns.splice(at, 1)
    return
  }
  const known = mcpCatalog().find((f) => f.name === name)
  fns.push(
    known
      ? { ...known, id: known.id || `fn-${name}-${Date.now()}` }
      : { id: `fn-${name}-${Date.now()}`, name, title: name, description: '' },
  )
}

function addFunction() {
  functions().push({ id: `fn-${Date.now()}`, name: '', title: '', description: '', params: [] })
}
function removeFunction(i: number) {
  functions().splice(i, 1)
}

// ---- Function parameters ---------------------------------------------------
/**
 * The argument rows of one function, seeded from its schema on first read so a
 * flow saved before this editor (or an imported one) opens with its arguments
 * listed. The editor speaks flat schemas only — a hand-written nested one is
 * flattened to its top-level properties, and rewritten in that form once edited.
 */
function params(f: Fn): ParamRow[] {
  if (!Array.isArray(f.params)) f.params = schemaToRows(f.parameters)
  return f.params
}
function addParam(f: Fn) {
  params(f).push({ id: `p-${Date.now()}`, name: '', type: 'string', description: '', required: false, options: '' })
  syncParams(f)
}
function removeParam(f: Fn, i: number) {
  params(f).splice(i, 1)
  syncParams(f)
}
/** Mirror the rows into `f.parameters`. Called on every edit of a row. */
function syncParams(f: Fn) {
  const schema = rowsToSchema(params(f))
  if (schema) f.parameters = schema
  else delete f.parameters
}

/** Rows → the JSON Schema the provider receives; undefined when nothing is named. */
function rowsToSchema(rows: ParamRow[]): Record<string, unknown> | undefined {
  const properties: Record<string, unknown> = {}
  const required: string[] = []
  for (const p of rows) {
    const name = p.name.trim()
    if (!name) continue // a half-typed row is simply not part of the schema yet
    const prop: Record<string, unknown> =
      p.type === 'string[]' ? { type: 'array', items: { type: 'string' } } : { type: p.type }
    if (p.description.trim()) prop.description = p.description.trim()
    const options = p.options.split(',').map((o) => o.trim()).filter(Boolean)
    if (p.type === 'string' && options.length) prop.enum = options
    properties[name] = prop
    if (p.required) required.push(name)
  }
  if (!Object.keys(properties).length) return undefined
  const schema: Record<string, unknown> = { type: 'object', properties }
  if (required.length) schema.required = required
  return schema
}

/** The inverse: a stored schema → editable rows. */
function schemaToRows(schema: Record<string, unknown> | undefined): ParamRow[] {
  const props = (schema?.properties ?? {}) as Record<string, Record<string, unknown>>
  const required = new Set(Array.isArray(schema?.required) ? (schema.required as string[]) : [])
  return Object.entries(props).map(([name, prop], i) => {
    const raw = String(prop?.type ?? 'string')
    const type: ParamType =
      raw === 'array' ? 'string[]' : PARAM_TYPES.includes(raw as ParamType) ? (raw as ParamType) : 'string'
    return {
      id: `p-${i}-${name}`,
      name,
      type,
      description: String(prop?.description ?? ''),
      required: required.has(name),
      options: Array.isArray(prop?.enum) ? (prop.enum as unknown[]).map(String).join(', ') : '',
    }
  })
}

// ---- LLM / MCP init messages (stored on data.body.messages) ----------------
// Both the LLM node and the MCP node's "With LLM" mode seed their conversation
// from an INIT template of at most two messages — a system message (index 0)
// and/or a user message (index 1). Either may be left empty (an empty box is not
// seated), and the content may embed {{$.path}} context vars. The plugin uses
// these only to seed the FIRST run; once the node's scope holds a conversation,
// the template is ignored — so they are never re-added on a resumed/looping run.
// Compiled straight through to the plugin's body.messages array.
//
// Either box can be filled from the Prompts library instead of typed: see
// PromptImporter, which writes a stored template into the box (replacing or
// appending). What lands here is plain text the drawer owns from then on — there
// is no live link back to the library record.
type ChatRole = 'system' | 'user'
interface ChatMsg {
  role: ChatRole
  content: string
}
// Order the two messages are stored (and read by the model) in.
const ROLE_ORDER: Record<ChatRole, number> = { system: 0, user: 1 }

function llmBody(): Record<string, unknown> {
  const body = (data().body as Record<string, unknown>) ?? {}
  data().body = body
  return body
}

// The messages array, migrating a legacy single `body.prompt` (previously the
// user turn) to a user message on first read.
function messages(): ChatMsg[] {
  const body = llmBody()
  if (!Array.isArray(body.messages)) {
    const legacy = typeof body.prompt === 'string' ? body.prompt : ''
    body.messages = legacy ? [{ role: 'user', content: legacy }] : []
    delete body.prompt
  }
  return body.messages as ChatMsg[]
}

function msgContent(role: ChatRole): string {
  return messages().find((m) => m.role === role)?.content ?? ''
}
// Write one role's box: upsert while it has text, drop it once cleared — so an
// empty box never lands in body.messages. Order stays system → user.
function setMsgContent(role: ChatRole, v: string) {
  const body = llmBody()
  const msgs = messages()
  const existing = msgs.find((m) => m.role === role)
  if (v.trim() === '') {
    if (existing) body.messages = msgs.filter((m) => m.role !== role)
    return
  }
  if (existing) {
    existing.content = v
    return
  }
  msgs.push({ role, content: v })
  msgs.sort((a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role])
}

const systemMsg = computed<string>({
  get: () => msgContent('system'),
  set: (v) => setMsgContent('system', v),
})
const userMsg = computed<string>({
  get: () => msgContent('user'),
  set: (v) => setMsgContent('user', v),
})

// Clear history (stored on data.body.clear_history). Off by default: the node
// resumes its conversation across runs, seeding the init messages once. When on,
// the plugin discards the node-scope conversation and re-seeds the two init
// messages on EVERY run — so a looping/resumed flow starts each pass fresh.
const clearHistory = computed<boolean>({
  get: () => llmBody().clear_history === true,
  set: (v) => {
    const body = llmBody()
    if (v) body.clear_history = true
    else delete body.clear_history
  },
})

// Max tool turns (MCP-llm only, stored on data.body.max_tool_turns). Caps the
// agentic loop: one turn is one model call plus the tools it requests. The backend
// floors this at MCP_MIN_TOOL_TURNS, so a value at the minimum is left off the body
// (backend uses its default), and only a higher value is persisted.
const MCP_MIN_TOOL_TURNS = 8
const maxToolTurns = computed<number>({
  get: () => {
    const v = llmBody().max_tool_turns
    return typeof v === 'number' && v > MCP_MIN_TOOL_TURNS ? v : MCP_MIN_TOOL_TURNS
  },
  set: (v) => {
    const body = llmBody()
    const n = Math.floor(Number(v))
    if (Number.isFinite(n) && n > MCP_MIN_TOOL_TURNS) body.max_tool_turns = n
    else delete body.max_tool_turns
  },
})

// ---- MCP node -------------------------------------------------------------
// The MCP node has two modes, chosen with an option toggle:
//   'tool' → expose the MCP server's tools to the flow (client only).
//   'llm'  → drive a model over those tools (LLM-like: prompt + provider profile
//            + bound functions). Connection params live on data.url/transport/auth
//            and are compiled into the plugin body (see the backend compiler).
type McpMode = 'tool' | 'llm'
const MCP_TRANSPORTS: { value: string; label: string }[] = [
  { value: 'streamable-http', label: 'Streamable HTTP' },
  { value: 'sse', label: 'SSE' },
  // { value: 'stdio', label: 'stdio' },
  { value: 'websocket', label: 'WebSocket' },
]

const mcpMode = computed<McpMode>({
  get: () => ((data().mcpMode as McpMode) === 'llm' ? 'llm' : 'tool'),
  set: (v) => {
    data().mcpMode = v
    // Keep the invoked plugin action in lockstep with the mode: 'llm' → the
    // agentic `run`, 'tool' → the single-shot `call_tool`.
    data().request = v === 'llm' ? 'run' : 'call_tool'
  },
})
// The single tool call_tool invokes ('tool' mode).
const mcpTool = computed<string>({
  get: () => (data().tool as string) || '',
  set: (v) => {
    data().tool = v
    // A different tool means a different argument shape — start clean.
    data().arguments = {}
  },
})
// The selected tool's loaded function entry and its JSON-schema, which drives
// the generated argument form (inspector-style). No usable schema → JSON only.
// `call_tool` ignores the whitelist, so the picker comes from the catalogue.
const selectedMcpFn = computed(() => mcpCatalog().find((f) => f.name === mcpTool.value))
const mcpToolSchema = computed<Record<string, unknown> | null>(() => {
  const s = selectedMcpFn.value?.inputSchema
  const properties = s && typeof s === 'object' ? (s as { properties?: object }).properties : undefined
  return properties && Object.keys(properties).length ? (s as Record<string, unknown>) : null
})
// call_tool arguments: edited via the schema-generated form when the tool's
// inputSchema allows it, or as raw JSON (the only view for schema-less tools).
const mcpArgsView = ref<'form' | 'json'>('form')
const mcpArgs = computed(() => {
  const a = data().arguments
  return a && typeof a === 'object' && !Array.isArray(a) ? (a as Record<string, unknown>) : {}
})
function onMcpArgsFormUpdate(v: unknown) {
  data().arguments = v && typeof v === 'object' ? v : {}
}
const mcpArgsText = ref('')
const mcpArgsError = ref<string | null>(null)
function syncMcpArgsText() {
  const args = data().arguments
  mcpArgsText.value = args && Object.keys(args as object).length ? JSON.stringify(args, null, 2) : ''
  mcpArgsError.value = null
}
watch(
  () => [props.node?.id, data().tool],
  () => {
    syncMcpArgsText()
    mcpArgsView.value = 'form'
  },
  { immediate: true },
)
// Entering the JSON view shows whatever the form built so far.
watch(mcpArgsView, (v) => {
  if (v === 'json') syncMcpArgsText()
})
function onMcpArgsInput(v: string) {
  mcpArgsText.value = v
  if (!v.trim()) {
    data().arguments = {}
    mcpArgsError.value = null
    return
  }
  try {
    data().arguments = JSON.parse(v)
    mcpArgsError.value = null
  } catch (e) {
    mcpArgsError.value = (e as Error).message
  }
}
const mcpUrl = computed<string>({
  get: () => (data().url as string) || '',
  set: (v) => {
    data().url = v
  },
})
const mcpTransport = computed<string>({
  get: () => (data().transport as string) || 'streamable-http',
  set: (v) => {
    data().transport = v
  },
})
const mcpAuth = computed<string>({
  get: () => (data().auth as string) || '',
  set: (v) => {
    data().auth = v
  },
})

// "Load tools" — connect to the configured MCP server (via the backend inflowv1
// proxy) and bind one function per advertised tool. Existing function ids are
// reused for tools that are still present so their output-port edges survive a
// reload; tools that disappear are dropped.
const mcpLoading = ref(false)
const mcpError = ref<string | null>(null)
const mcpLoadedAt = ref<number | null>(null)

async function loadMcpTools() {
  const pluginId = String(data().pluginId ?? '')
  if (!pluginId) {
    mcpError.value = 'This MCP node has no plugin id — drop it from the palette (needs a running backend) to load tools.'
    return
  }
  if (!mcpUrl.value.trim()) {
    mcpError.value = 'Set the MCP server URL first.'
    return
  }
  mcpLoading.value = true
  mcpError.value = null
  try {
    const tools = await nodeRegistryApi.mcpTools(pluginId, {
      url: mcpUrl.value.trim(),
      transport: mcpTransport.value,
      auth: mcpAuth.value.trim() || undefined,
    })
    const existing = functions()
    const hadSelection = existing.length > 0
    const catalogue = (tools ?? []).map((t: McpTool) => {
      const prior = existing.find((f) => f.name === t.name)
      return {
        id: prior?.id ?? `fn-${t.name}-${Date.now()}`,
        name: t.name,
        title: t.title || t.name,
        description: t.description || '',
        inputSchema: t.inputSchema,
      }
    })
    data().mcpToolCatalog = catalogue

    // Reloading must never widen what the model may call, so an existing
    // selection is only intersected with what the server still advertises.
    data().functions = hadSelection
      ? catalogue.filter((f) => existing.some((e) => e.name === f.name))
      : catalogue.map((f) => ({ ...f }))
    // The previously selected tool may have vanished from the server — drop the
    // stale selection (and its arguments) rather than calling a ghost tool.
    if (mcpTool.value && !mcpCatalog().some((f) => f.name === mcpTool.value)) {
      mcpTool.value = ''
    }
    mcpLoadedAt.value = Date.now()
  } catch (err) {
    mcpError.value = (err as Error).message
  } finally {
    mcpLoading.value = false
  }
}

// ---- HTTP (data.body: { method, url, headers[], query[], body }) -----------
// The per-request fields. They live under `data.body`, which the backend
// NODE_HTTP compiler case ships to the http plugin verbatim (connection-level
// auth / base URL come from the Settings profile above, not here). headers and
// query are { key, value } rows the plugin turns into request headers / query
// string; the body is a raw string (may embed {{$.path}} context vars).
const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const
interface HttpKV {
  key: string
  value: string
}
/** The node's `body` object, created on first edit (a node dropped and never
 *  opened stays exactly as the palette made it). */
function httpBody(): Record<string, unknown> {
  if (!data().body || typeof data().body !== 'object') data().body = {}
  return data().body as Record<string, unknown>
}
const httpMethod = computed<string>({
  get: () => (httpBody().method as string) || 'GET',
  set: (v) => {
    httpBody().method = v
  },
})
const httpUrl = computed<string>({
  get: () => (httpBody().url as string) || '',
  set: (v) => {
    httpBody().url = v
  },
})
const httpReqBody = computed<string>({
  get: () => (httpBody().body as string) || '',
  set: (v) => {
    httpBody().body = v
  },
})
/** body_type (json|form|text) → the default Content-Type the plugin sets when a
 *  body is present and no explicit Content-Type header was given. */
const HTTP_BODY_TYPES = [
  { value: 'json', label: 'JSON' },
  { value: 'form', label: 'Form' },
  { value: 'text', label: 'Text' },
] as const
const httpBodyType = computed<string>({
  get: () => (httpBody().body_type as string) || 'json',
  set: (v) => {
    httpBody().body_type = v
  },
})
/** Methods that carry no request body — the body editor is hidden for them. */
const httpHasBody = computed(() => !['GET', 'HEAD'].includes(httpMethod.value))
function httpHeaders(): HttpKV[] {
  if (!Array.isArray(httpBody().headers)) httpBody().headers = []
  return httpBody().headers as HttpKV[]
}
function addHttpHeader() {
  httpHeaders().push({ key: '', value: '' })
}
function removeHttpHeader(i: number) {
  httpHeaders().splice(i, 1)
}
function httpQuery(): HttpKV[] {
  if (!Array.isArray(httpBody().query)) httpBody().query = []
  return httpBody().query as HttpKV[]
}
function addHttpQuery() {
  httpQuery().push({ key: '', value: '' })
}
function removeHttpQuery(i: number) {
  httpQuery().splice(i, 1)
}

// ---- AI Decision: subject + evidence + typed questions -----------------------
// The node evaluates `body.state` against `questions` on a decision model — the
// settings profile decides both which protocol (System One or the Decisions
// API) and which service on it answers; neither changes anything here. Each
// question is typed — choice / score / noul — and declares the answers it may
// return as `options` rows: the same {name, description} shape as an LLM bound
// function, for the same reason. `name` is the option's identity and, prefixed
// by the question id, its outbound-port route tag (`category.billing`);
// `description` is what the model reads to decide whether the state matches it.
// A routed question (`route`, default on) turns every option into a port;
// `route` off keeps its answer as data only. The compiler ships `questions` and
// `evidence` next to `body` (see the api's decisionQuestions /
// decisionEvidence), dropping the row ids.
type DecisionType = 'choice' | 'score' | 'noul'
const DECISION_TYPES: { value: DecisionType; label: string; hint: string }[] = [
  { value: 'choice', label: 'Choice', hint: 'pick one of the options (1–255)' },
  { value: 'score', label: 'Score', hint: 'place on ordered levels, lowest first (2–10)' },
  { value: 'noul', label: 'Yes / No', hint: 'is the statement true?' },
]
const decisionTypeOptions = DECISION_TYPES
function decisionTypeHint(type: unknown): string {
  return DECISION_TYPES.find((entry) => entry.value === type)?.hint ?? ''
}
interface DecisionOption {
  id: string
  name: string
  description: string
}
/** One named value a structured question cites by backtick (`policy`). The
 *  compiler folds these and `instructions` into the API's object form — the
 *  question in one field, each reference under its own name — which is how a
 *  question carries the data it needs without that data going into the state. */
interface DecisionReference {
  id: string
  name: string
  value: string
}
interface DecisionQuestion {
  id: string
  type: DecisionType
  instructions: string
  references: DecisionReference[]
  route: boolean
  min_confidence: number
  options: DecisionOption[]
}
/** One chunk of reference material the decision rests on. `source` is its
 *  provenance (a file, a URL, a row id) and doubles as the handle a question
 *  cites; `text` is the chunk. Both are templates. */
interface DecisionEvidence {
  id: string
  source: string
  text: string
}
/** The node's `body` object, created on first edit. */
function decisionBody(): Record<string, unknown> {
  if (!data().body || typeof data().body !== 'object') data().body = {}
  return data().body as Record<string, unknown>
}
const decisionState = computed<string>({
  get: () => (decisionBody().state as string) || '',
  set: (v) => {
    decisionBody().state = v
  },
})
/** The question rows, normalised on read: a row written by the AI designer or
 *  an import may omit `route` (meaning on) or `min_confidence` (off), and a
 *  checkbox bound to `undefined` would show the opposite of what runs. An
 *  imported row may also carry `instructions` as the API's object form, which
 *  this editor's textarea cannot hold — it is split back into the question text
 *  and its reference rows so the drawer shows all of it. */
function decisionQuestions(): DecisionQuestion[] {
  if (!Array.isArray(data().questions)) data().questions = []
  const rows = data().questions as DecisionQuestion[]
  for (const q of rows) {
    if (q.route === undefined) q.route = true
    if (typeof q.min_confidence !== 'number') q.min_confidence = 0
    if (!q.type) q.type = 'choice'
    if (q.instructions && typeof q.instructions === 'object') splitStructuredInstructions(q)
    if (!Array.isArray(q.references)) q.references = []
  }
  return rows
}
/** Unpack the API's structured instructions into the two halves the drawer
 *  edits: the `question` field becomes the question text, every other field a
 *  named reference row. The compiler puts them back together. */
function splitStructuredInstructions(q: DecisionQuestion) {
  const obj = q.instructions as unknown as Record<string, unknown>
  const stamp = Date.now()
  const refs: DecisionReference[] = []
  let i = 0
  for (const [name, value] of Object.entries(obj)) {
    if (name === 'question') continue
    refs.push({ id: `ref-${stamp}-${i++}`, name, value: String(value ?? '') })
  }
  q.instructions = String(obj.question ?? '')
  q.references = [...(Array.isArray(q.references) ? q.references : []), ...refs]
}
/** The two fixed rows of a yes/no question — only their descriptions are edited. */
function noulOptions(): DecisionOption[] {
  const stamp = Date.now()
  return [
    { id: `opt-${stamp}-yes`, name: 'yes', description: '' },
    { id: `opt-${stamp}-no`, name: 'no', description: '' },
  ]
}
function addDecisionQuestion() {
  decisionQuestions().push({
    id: '',
    type: 'choice',
    instructions: '',
    references: [],
    route: true,
    min_confidence: 0,
    options: [],
  })
}
function removeDecisionQuestion(i: number) {
  decisionQuestions().splice(i, 1)
}
/** Keep the option rows shaped for the type: a yes/no question has exactly the
 *  two fixed rows, so switching to it replaces whatever was there; switching
 *  away from it starts the free-form list empty. */
function onDecisionTypeChange(q: DecisionQuestion) {
  if (q.type === 'noul') q.options = noulOptions()
  else if (q.options.some((o) => o.name === 'yes' || o.name === 'no') && q.options.length === 2) q.options = []
}
function decisionOptions(q: DecisionQuestion): DecisionOption[] {
  if (!Array.isArray(q.options)) q.options = []
  if (q.type === 'noul' && q.options.length !== 2) q.options = noulOptions()
  return q.options
}
function addDecisionOption(q: DecisionQuestion) {
  decisionOptions(q).push({ id: `opt-${Date.now()}`, name: '', description: '' })
}
function removeDecisionOption(q: DecisionQuestion, i: number) {
  decisionOptions(q).splice(i, 1)
}
/** The evidence rows, created on first edit. Order matters: a question cites a
 *  chunk by index (`evidence[0].text`), so a row is never silently reordered. */
function decisionEvidence(): DecisionEvidence[] {
  if (!Array.isArray(data().evidence)) data().evidence = []
  return data().evidence as DecisionEvidence[]
}
function addDecisionEvidence() {
  decisionEvidence().push({ id: `ev-${Date.now()}`, source: '', text: '' })
}
function removeDecisionEvidence(i: number) {
  decisionEvidence().splice(i, 1)
}
/** The reference rows of one question, created on first edit. */
function decisionReferences(q: DecisionQuestion): DecisionReference[] {
  if (!Array.isArray(q.references)) q.references = []
  return q.references
}
function addDecisionReference(q: DecisionQuestion) {
  decisionReferences(q).push({ id: `ref-${Date.now()}`, name: '', value: '' })
}
function removeDecisionReference(q: DecisionQuestion, i: number) {
  decisionReferences(q).splice(i, 1)
}

/** Sum of ports the node currently derives — to explain the exception port. */
const decisionRoutedOptions = computed(() =>
  decisionQuestions()
    .filter((q) => decisionQuestionRoutes(q as unknown as Record<string, unknown>))
    .reduce((n, q) => n + decisionOptions(q).length, 0),
)

// ---- Code (logic_rule) -----------------------------------------------------
const code = computed<string>({
  get: () => (data().logic_rule as string) || '',
  set: (v) => {
    data().logic_rule = v
  },
})
const opaResult = computed<string>({
  get: () => (data().opa_result as string) || '',
  set: (v) => {
    data().opa_result = v
  },
})

// A `js` node has no function to return from — its output is the last
// expression. Someone editing by hand still reaches for `return`, so when the
// editor loses focus we rewrite a trailing `return X` into `;(X)` (see
// normalizeJsReturn). Left alone for OPA/Rego.
function normalizeCode() {
  if (lang.value !== 'opa') code.value = normalizeJsReturn(code.value)
}

// ---- Continue After (until) ------------------------------------------------
// The schedule is either a relative delay — a unit (`mode`) times an amount
// (`value`) — or an absolute date/time (`mode === 'at'`, held in `at`). Both
// resolve to a single unix time downstream: the backend compiler turns `at`
// into an absolute epoch and a delay into `delaySeconds`, and the continue.at
// svc handler schedules the resumed process from it.
type UntilMode = 'seconds' | 'minutes' | 'hour' | 'day' | 'at'
const UNTIL_UNITS: { id: UntilMode; label: string }[] = [
  { id: 'seconds', label: 'Seconds' },
  { id: 'minutes', label: 'Minutes' },
  { id: 'hour', label: 'Hours' },
  { id: 'day', label: 'Days' },
]

const untilMode = computed<UntilMode>({
  get: () => (data().mode as UntilMode) || 'hour',
  set: (v) => {
    data().mode = v
  },
})
const untilValue = computed<number>({
  get: () => {
    const v = Number(data().value)
    return Number.isFinite(v) ? v : 0
  },
  set: (v) => {
    data().value = Number(v) || 0
  },
})
const untilAt = computed<string>({
  get: () => (data().at as string) || '',
  set: (v) => {
    data().at = v
  },
})

// ---- Goto ({ flowId, from_nodeId, end_nodeId } + titles) --------------------
// Mirrors the Inflowenger inspector's Goto drawer: pick a target flow, then a
// from / end node from that flow's nodes.
interface GotoData {
  flowId: string
  flowTitle?: string
  from_nodeId: string
  from_nodeTitle?: string
  end_nodeId: string
  end_nodeTitle?: string
}
interface NodeOption {
  id: string
  label: string
}

const route = useRoute()
const currentFlowId = computed(() => String(route.params.id ?? ''))

// The Goto picker needs a title per flow, nothing of the graph — so the list
// rows (summaries) are exactly what it holds; the chosen target's nodes are
// fetched on their own below.
const flows = ref<FlowSummary[]>([])
const flowsLoading = ref(false)
const targetNodes = ref<NodeOption[]>([])
const nodesLoading = ref(false)

function goto(): GotoData {
  const g = data().goto
  if (!g || typeof g !== 'object') {
    data().goto = { flowId: '', from_nodeId: '', end_nodeId: '' }
  }
  return data().goto as GotoData
}

const gotoFlowId = computed<string>({
  get: () => goto().flowId || '',
  set: (id) => {
    const g = goto()
    g.flowId = id
    g.flowTitle = flows.value.find((f) => f.id === id)?.title ?? ''
    // Reset node selections when the target flow changes.
    g.from_nodeId = ''
    g.from_nodeTitle = ''
    g.end_nodeId = ''
    g.end_nodeTitle = ''
    loadTargetNodes(id)
  },
})
const gotoFrom = computed<string>({
  get: () => goto().from_nodeId || '',
  set: (id) => {
    const g = goto()
    g.from_nodeId = id
    g.from_nodeTitle = targetNodes.value.find((n) => n.id === id)?.label ?? ''
  },
})
const gotoEnd = computed<string>({
  get: () => goto().end_nodeId || '',
  set: (id) => {
    const g = goto()
    g.end_nodeId = id
    g.end_nodeTitle = targetNodes.value.find((n) => n.id === id)?.label ?? ''
  },
})

async function loadTargetNodes(flowId: string) {
  // Empty flowId means "this workflow" — the engine treats that the same way.
  const id = flowId || currentFlowId.value
  if (!id) {
    targetNodes.value = []
    return
  }
  nodesLoading.value = true
  try {
    const rec = await flowsApi.get(id)
    targetNodes.value = (rec.view_flow?.nodes ?? [])
      .filter((n) => n.id !== props.node.id)
      .map((n) => ({
        id: n.id,
        label: (n.data as { title?: string })?.title || n.id,
      }))
  } catch {
    targetNodes.value = []
  } finally {
    nodesLoading.value = false
  }
}

// Re-read a plugin node's action form whenever the drawer lands on one. The
// component is keyed by node id upstream, so this fires once per node opened.
watch(
  isPluginAction,
  (on) => {
    if (!on) return
    void loadPluginForm()
    void loadPluginCandidates()
  },
  { immediate: true },
)
// After a re-bind (install or pick) stamps this node's extensionId, load the form
// the freshly-bound plugin serves — the node becomes configurable in place.
watch(
  () => data().extensionId,
  (id, prev) => {
    if (isPluginAction.value && id && id !== prev) void loadPluginForm()
  },
)

// Load the flow list (and the chosen target's nodes — or this flow, when
// flowId is empty for a self-Goto) for a Goto node.
watch(
  isGoto,
  async (on) => {
    if (!on || flows.value.length) return
    flowsLoading.value = true
    try {
      const page = await flowsApi.list({ per_page: 100 })
      flows.value = page.list
    } catch {
      flows.value = []
    } finally {
      flowsLoading.value = false
    }
    loadTargetNodes(gotoFlowId.value)
  },
  { immediate: true },
)

onMounted(() => {
  if (isGoto.value) loadTargetNodes(gotoFlowId.value)
})

watch(gotoFlowId, (id) => {
  if (isGoto.value) loadTargetNodes(id)
})

// Other workflows plus the current one (empty value = self-Goto).
const targetFlows = computed(() => flows.value.filter((f) => f.id !== currentFlowId.value))
</script>

<template>
  <div class="space-y-4">
    <!-- ================= Code / Rule ================= -->
    <template v-if="isCode">
      <!-- Language toggle (Rule supports either; js/opa nodes are fixed) -->
      <div v-if="showLangToggle" class="space-y-1.5">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Language</label>
        <div class="flex gap-2">
          <button
            v-for="opt in (['js', 'opa'] as const)"
            :key="opt"
            class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors"
            :style="lang === opt
              ? { background: 'var(--accent)', color: 'var(--accent-fg)', borderColor: 'var(--accent)' }
              : { color: 'var(--fg-muted)' }"
            @click="lang = opt"
          >
            <Icon name="node-code" :size="14" />
            {{ opt === 'js' ? 'JavaScript' : 'OPA / Rego' }}
          </button>
        </div>
      </div>

      <!-- Result variable (OPA only) -->
      <div v-if="showResultVar" class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Result variable</label>
        <input v-model="opaResult" class="input font-mono text-xs" placeholder="e.g. allow, result, permit" />
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          The Rego variable whose value is shipped as this node's output.
        </p>
      </div>

      <!-- Code editor -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
          {{ lang === 'opa' ? 'Policy (Rego)' : 'Code (JavaScript)' }}
        </label>
        <CodeEditor
          v-model="code"
          :language="lang === 'opa' ? 'opa' : 'js'"
          inline
          wrap
          @blur="normalizeCode"
          :placeholder="lang === 'opa' ? 'package flomorphic\n\nscope_data := input # scoped context: input.<field>\ncriteria := data # Conditions key/values: data.<key>\n\nresult := true' : 'let scopedData = input // the slice selected by `scope`\n\nlet result = { ok: true }\n\nresult // last expression is the output'"
        />
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          <template v-if="lang === 'opa'">
            The scoped context is <code>input</code> and the Conditions key/values are <code>data</code>. The
            node outputs whichever Rego variable the <strong>result variable</strong> above names.
          </template>
          <template v-else>
            The scoped context arrives as <code>input</code>. The value of the <strong>last expression</strong>
            is the node output — there is no <code>return</code>, so end the code by naming the value to emit.
          </template>
        </p>
      </div>

      <!-- Conditions (OPA criteria / Rule) -->
      <div v-if="showConditions" class="space-y-1.5">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Conditions</label>
          <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addCondition">
            <Icon name="plus" :size="13" /> Add
          </button>
        </div>
        <div v-for="(c, i) in conditions()" :key="i" class="flex items-center gap-2">
          <input v-model="c.key" class="input w-32 font-mono text-xs" placeholder="key" />
          <input v-model="c.value" class="input flex-1 font-mono text-xs" placeholder="value" />
          <button
            class="shrink-0 rounded-lg p-1.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
            @click="removeCondition(i)"
          >
            <Icon name="x" :size="15" />
          </button>
        </div>
        <p v-if="conditions().length === 0" class="text-[11px] text-fg-subtle">No conditions — the code runs as-is.</p>
      </div>

      <!-- Handlers → output ports (Rule) -->
      <div v-if="showHandlers" class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            Output handlers
            <span class="ml-1 font-normal normal-case text-fg-subtle">— one outbound port each, tagged by name</span>
          </label>
          <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addHandler">
            <Icon name="plus" :size="13" /> Add
          </button>
        </div>
        <div v-for="(h, i) in handlers()" :key="h.id" class="flex items-center gap-2">
          <span class="h-3 w-3 shrink-0 rounded-full" :style="{ background: h.color }" />
          <input
            :value="handlerNameOf(h)"
            class="input w-28 font-mono text-xs"
            placeholder="name"
            title="The route tag this branch fires — edges leaving its port carry it"
            @input="setHandlerName(h, ($event.target as HTMLInputElement).value)"
          />
          <input v-model="h.title" class="input flex-1 text-xs" placeholder="title" />
          <button
            class="shrink-0 rounded-lg p-1.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
            @click="removeHandler(i)"
          >
            <Icon name="x" :size="15" />
          </button>
        </div>
        <p v-if="handlers().length === 0" class="text-[11px] text-fg-subtle">
          No handlers yet — add one to expose a routed output port.
        </p>
        <p v-else class="text-[11px] leading-relaxed text-fg-subtle">
          <strong>Name</strong> is the tag the contract fires and every edge drawn from that port carries, so
          the rule's decision has to name it. <strong>Title</strong> only labels the port on the canvas.
        </p>
      </div>
    </template>

    <!-- ================= Imported plugin action ================= -->
    <template v-else-if="isPluginAction">
      <!-- Unrecognized: no installed plugin binds this action yet. -->
      <div
        v-if="isUnrecognized"
        class="space-y-2.5 rounded-lg border p-3"
        :style="{
          borderColor: 'color-mix(in srgb, var(--warning) 40%, var(--line))',
          background: 'color-mix(in srgb, var(--warning) 8%, transparent)',
        }"
      >
        <p class="flex items-start gap-1.5 text-[12px] font-semibold text-warning">
          <Icon name="alert-triangle" :size="14" class="mt-px shrink-0" />
          {{ withheldPlugin ? 'Pick a plugin for this node' : 'Unrecognized plugin' }} — {{ missingName }}
        </p>
        <p v-if="withheldPlugin" class="text-[11.5px] leading-relaxed text-fg-muted">
          This flow was installed with the plugin for <code class="font-mono">{{ pluginActionName }}</code> left to
          you: more than one plugin here can serve it, so nothing guessed which one this flow means. Pick it below —
          every node using {{ missingName }} follows. A run errors until one is picked.
        </p>
        <p v-else class="text-[11.5px] leading-relaxed text-fg-muted">
          Nothing installed here provides <code class="font-mono">{{ pluginActionName }}</code> yet.
          <template v-if="missingPlugin?.repo">Install it from its repo</template>
          <template v-else>Register or start its plugin in Extensions — a dev plugin ships no repo to fetch</template
          ><template v-if="actionProviders.length">, or pick a plugin already installed</template>. This node — and
          every node using {{ missingName }} — reconnects once it's here. A run errors until it does.
        </p>

        <!-- Pick a plugin already installed that serves this action. -->
        <div v-if="actionProviders.length" class="space-y-1">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Use an installed plugin</label>
          <button
            v-for="p in actionProviders"
            :key="p.pluginId"
            class="flex w-full items-center gap-2 rounded-md border bg-surface px-2.5 py-1.5 text-left text-[12px] hover:border-[color:var(--accent)]"
            @click="selectProvider(p.pluginId)"
          >
            <Icon name="plugin" :size="13" class="shrink-0 text-accent" />
            <span class="min-w-0 flex-1 truncate font-medium text-fg">{{ p.pluginName }}</span>
            <span class="shrink-0 font-mono text-[10px] text-fg-subtle">{{ p.pluginId }}</span>
          </button>
        </div>

        <!-- Install from the repo the file recorded. -->
        <div class="flex flex-wrap items-center gap-2">
          <Button v-if="missingPlugin?.repo" variant="primary" icon="external-link" @click="installFromRepo">
            Install {{ missingName }} from repo
          </Button>
          <a
            v-if="missingPlugin?.repo"
            :href="missingPlugin.repo"
            target="_blank"
            rel="noopener noreferrer"
            class="min-w-0 truncate font-mono text-[10.5px] text-accent hover:underline"
            >{{ missingPlugin.repo }}</a
          >
          <RouterLink
            v-else
            :to="{ name: 'extensions' }"
            class="text-[11.5px] text-accent hover:underline"
          >
            Add it in Extensions →
          </RouterLink>
        </div>
      </div>

      <div class="flex items-center gap-2 rounded-lg border bg-surface-2 px-3 py-2">
        <Icon name="plugin" :size="14" class="shrink-0 text-accent" />
        <div class="min-w-0">
          <p class="truncate text-[12px] font-medium text-fg">{{ pluginActionName || 'no action' }}</p>
          <p v-if="data().pluginId" class="truncate font-mono text-[10.5px] text-fg-subtle">{{ data().pluginId }}</p>
        </div>
      </div>

      <div v-if="!pluginActionName" class="rounded-lg border border-dashed px-3 py-4 text-[12px] text-fg-muted">
        This node carries no action. Drag it from the palette's Plugins tab so it knows which method to call.
      </div>

      <div v-else-if="!pluginHasFields" class="rounded-lg border border-dashed px-3 py-4 text-[12px] text-fg-muted">
        This action takes no parameters — it runs on the node's scope alone.
      </div>

      <div v-else class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
          Parameters
          <span class="ml-1 font-normal normal-case text-fg-subtle">— the form the plugin serves for this action</span>
        </label>
        <PluginForm
          :form="pluginForm!"
          v-model="pluginBody"
          :plugin-id="String(data().pluginId ?? '')"
          :method="pluginActionName"
          :settings="pluginSettings"
        />
      </div>

      <p v-if="pluginFormStale" class="flex items-start gap-1.5 text-[11px] leading-relaxed text-warning">
        <Icon name="info" :size="12" class="mt-0.5 shrink-0" />
        <span>
          The plugin didn't answer, so these are the fields it asked for when this node was added. Start it to get the
          current form.
        </span>
      </p>

      <p class="text-[11px] leading-relaxed text-fg-subtle">
        Credentials and endpoints come from the settings profile above, shared by every node of this plugin. Re-sync the
        plugin in Extensions if it has gained or dropped actions.
      </p>
    </template>

    <!-- ================= LLM ================= -->
    <template v-else-if="isLlm">
      <!-- Init messages: an optional system + user message (see LlmMessages block). -->
      <div class="space-y-2">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
          Init messages
          <span class="ml-1 font-normal normal-case text-fg-subtle">— seed the conversation</span>
        </label>

        <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
          <input v-model="clearHistory" type="checkbox" class="mt-0.5 shrink-0" />
          <span>
            <span class="font-semibold">Clear history</span>
            <span class="mt-0.5 block text-[11px] leading-relaxed text-fg-subtle">
              Re-seed these init messages on <strong>every</strong> run, discarding any conversation the
              node built up. Leave off to resume the conversation across runs (seed once).
            </span>
          </span>
        </label>

        <div class="space-y-1 rounded-lg border p-2">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">System</span>
            <div class="flex items-center gap-3">
              <PromptExpander v-model="systemMsg" label="System" />
              <PromptImporter v-model="systemMsg" label="System" />
            </div>
          </div>
          <textarea
            v-model="systemMsg"
            rows="4"
            spellcheck="false"
            class="input resize-none font-mono text-xs leading-relaxed"
            placeholder="You are a helpful assistant. {{$.some.context}}"
          />
        </div>

        <div class="space-y-1 rounded-lg border p-2">
          <div class="flex items-center justify-between">
            <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">User</span>
            <div class="flex items-center gap-3">
              <PromptExpander v-model="userMsg" label="User" />
              <PromptImporter v-model="userMsg" label="User" />
            </div>
          </div>
          <textarea
            v-model="userMsg"
            rows="5"
            spellcheck="false"
            class="input resize-none font-mono text-xs leading-relaxed"
            placeholder="Summarize this: {{$.input}}"
          />
        </div>

        <p class="text-[11px] leading-relaxed text-fg-subtle">
          These two messages seed the conversation on the <strong>first</strong> run only — either can
          be left empty. Once the node has a conversation they are not re-added. Content may embed
          <code v-pre>{{$.path}}</code> context vars, or <code v-pre>{{$this.path}}</code> to read from
          this node's own scope slice — with a scope like <code>$.tickets[*]</code> the node runs once
          per ticket and <code v-pre>{{$this.body}}</code> is that run's ticket. The provider, key and
          model come from the Settings profile above.
        </p>
      </div>

      <!-- Functions → output ports -->
      <div class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            Functions
            <span class="ml-1 font-normal normal-case text-fg-subtle">— one outbound port each, tagged by name</span>
          </label>
          <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addFunction">
            <Icon name="plus" :size="13" /> Add
          </button>
        </div>
        <div v-for="(f, i) in functions()" :key="f.id" class="space-y-1.5 rounded-lg border p-2">
          <div class="flex items-center gap-2">
            <input v-model="f.name" class="input w-32 font-mono text-xs" placeholder="name" />
            <input v-model="f.title" class="input flex-1 text-xs" placeholder="title" />
            <button
              class="shrink-0 rounded-lg p-1.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
              @click="removeFunction(i)"
            >
              <Icon name="x" :size="15" />
            </button>
          </div>
          <textarea
            v-model="f.description"
            rows="2"
            class="input w-full text-xs"
            placeholder="description — tell the model when to call this function (required)"
          />

          <!-- Parameters → the function's JSON-schema arguments -->
          <div class="space-y-1.5 border-t pt-2">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                Parameters
                <span class="ml-1 font-normal normal-case">— arguments the model fills in</span>
              </span>
              <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addParam(f)">
                <Icon name="plus" :size="12" /> Add
              </button>
            </div>

            <div v-for="(p, pi) in params(f)" :key="p.id" class="space-y-1 rounded-lg border border-dashed p-2">
              <div class="flex items-center gap-2">
                <input
                  v-model="p.name"
                  class="input w-28 font-mono text-xs"
                  placeholder="arg name"
                  @input="syncParams(f)"
                />
                <select v-model="p.type" class="input w-24 text-xs" title="Type" @change="syncParams(f)">
                  <option v-for="t in PARAM_TYPES" :key="t" :value="t">{{ t }}</option>
                </select>
                <label
                  class="flex items-center gap-1 text-[11px] text-fg-subtle"
                  title="The model must supply this argument when it calls the function"
                >
                  <input v-model="p.required" type="checkbox" @change="syncParams(f)" />
                  required
                </label>
                <button
                  class="ml-auto shrink-0 rounded-lg p-1 text-fg-subtle hover:bg-danger-soft hover:text-danger"
                  @click="removeParam(f, pi)"
                >
                  <Icon name="x" :size="14" />
                </button>
              </div>
              <input
                v-model="p.description"
                class="input w-full text-xs"
                placeholder="description — what this argument holds (the model reads it)"
                @input="syncParams(f)"
              />
              <input
                v-if="p.type === 'string'"
                v-model="p.options"
                class="input w-full font-mono text-xs"
                placeholder="allowed values, comma-separated (optional)"
                @input="syncParams(f)"
              />
            </div>

            <p v-if="params(f).length === 0" class="text-[11px] text-fg-subtle">
              No parameters — the model calls this function with no arguments.
            </p>
          </div>
        </div>
        <p v-if="functions().length === 0" class="text-[11px] text-fg-subtle">
          No functions bound — add one and the model can route to its output port.
        </p>
        <p v-else class="text-[11px] leading-relaxed text-fg-subtle">
          The arguments the model fills in for the called function arrive on this node's output under
          <code>tool_calls[].arguments</code>, so a downstream node can read them from
          <code>{{ '$.' + (String(data().key || '') || 'messages') }}</code>.
        </p>
        <p v-if="functions().length" class="text-[11px] leading-relaxed text-fg-subtle">
          Binding functions replaces the node's plain output with these ports, so it also grows an
          <strong>exception</strong> port: the plugin routes there when it errors or hits an unknown
          mode, so the flow continues into whatever you wire to it instead of stopping. It is
          plugin-side and fixed — edges leaving it always carry the
          <code>{{ EXCEPTION_TAG }}</code> tag.
        </p>
        <p v-if="functions().length" class="text-[11px] leading-relaxed text-fg-subtle">
          One of those is a <strong>decision</strong>, not a failure: when the model answers with
          prose instead of calling any of your functions, the node worked — that is an ordinary
          turn, and this branch is drawn for it. It does not mark the node failed, and
          <strong>Stop on error</strong> does not stop the run at it. A provider error, or the model
          calling a function you did not bind, <em>are</em> failures: those mark the node failed, so
          Stop on error still ends the run there. Either way <code>code</code>,
          <code>error</code> and the whole conversation land on the node's output for the branch to
          read.
        </p>
      </div>
    </template>

    <!-- ================= MCP ================= -->
    <template v-else-if="isMcp">
      <!-- Mode: expose the MCP tools only, or drive an LLM over them. -->
      <div class="space-y-1.5">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Mode</label>
        <div class="flex gap-2">
          <button
            v-for="opt in ([{ id: 'tool', label: 'MCP Tool Only' }, { id: 'llm', label: 'MCP With LLM' }] as const)"
            :key="opt.id"
            class="flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors"
            :style="mcpMode === opt.id
              ? { background: 'var(--accent)', color: 'var(--accent-fg)', borderColor: 'var(--accent)' }
              : { color: 'var(--fg-muted)' }"
            @click="mcpMode = opt.id"
          >
            <Icon :name="opt.id === 'llm' ? 'node-llm' : 'node-mcp'" :size="14" />
            {{ opt.label }}
          </button>
        </div>
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          {{ mcpMode === 'llm'
            ? 'Drives a model (provider config from the Settings profile above) that can call the MCP server\'s tools. '
            : 'Exposes the MCP server\'s tools to the flow. No model is called here.' }}
        </p>
      </div>

      <!-- MCP server connection -->
      <div class="space-y-2 border-t pt-3">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">MCP server</label>
        <div class="space-y-1">
          <input v-model="mcpUrl" class="input font-mono text-xs" placeholder="https://mcp.example.com/mcp" />
          <p class="text-[11px] text-fg-subtle">The MCP server endpoint to connect to.</p>
        </div>
        <div class="flex gap-2">
          <select v-model="mcpTransport" class="input flex-1 text-xs" title="Transport">
            <option v-for="t in MCP_TRANSPORTS" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
          <input v-model="mcpAuth" class="input flex-1 font-mono text-xs" placeholder="auth token (optional)" />
        </div>
      </div>

      <!-- With-LLM: init messages (system + user) + tools loaded as functions -->
      <template v-if="mcpMode === 'llm'">
        <div class="space-y-2 border-t pt-3">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            Init messages
            <span class="ml-1 font-normal normal-case text-fg-subtle">— seed the conversation</span>
          </label>

          <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
            <input v-model="clearHistory" type="checkbox" class="mt-0.5 shrink-0" />
            <span>
              <span class="font-semibold">Clear history</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-fg-subtle">
                Re-seed these init messages on <strong>every</strong> run, discarding any conversation the
                node built up. Leave off to resume the conversation across runs (seed once).
              </span>
            </span>
          </label>

          <label class="flex items-start gap-2 rounded-lg border p-2 text-xs">
            <input
              v-model.number="maxToolTurns"
              type="number"
              :min="MCP_MIN_TOOL_TURNS"
              step="1"
              class="input w-20 shrink-0 text-xs"
            />
            <span>
              <span class="font-semibold">Max tool turns</span>
              <span class="mt-0.5 block text-[11px] leading-relaxed text-fg-subtle">
                Cap on agentic loop turns — one turn is one model call plus the tools it requests. Raise it
                for multi-step tasks that need more back-and-forth. Minimum {{ MCP_MIN_TOOL_TURNS }}.
              </span>
            </span>
          </label>

          <div class="space-y-1 rounded-lg border p-2">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">System</span>
              <div class="flex items-center gap-3">
              <PromptExpander v-model="systemMsg" label="System" />
              <PromptImporter v-model="systemMsg" label="System" />
            </div>
            </div>
            <textarea
              v-model="systemMsg"
              rows="4"
              spellcheck="false"
              class="input resize-none font-mono text-xs leading-relaxed"
              placeholder="You are a helpful assistant with access to MCP tools. {{$.some.context}}"
            />
          </div>

          <div class="space-y-1 rounded-lg border p-2">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">User</span>
              <div class="flex items-center gap-3">
              <PromptExpander v-model="userMsg" label="User" />
              <PromptImporter v-model="userMsg" label="User" />
            </div>
            </div>
            <textarea
              v-model="userMsg"
              rows="5"
              spellcheck="false"
              class="input resize-none font-mono text-xs leading-relaxed"
              placeholder="{{$.input}}"
            />
          </div>

          <p class="text-[11px] leading-relaxed text-fg-subtle">
            These two messages seed the agent's conversation on the <strong>first</strong> run only —
            either can be left empty. Once the node has a conversation they are not re-added. Content
            may embed <code v-pre>{{$.path}}</code> context vars, or <code v-pre>{{$this.path}}</code>
            to read from this node's own scope slice — with a scope like <code>$.tickets[*]</code> the
            node runs once per ticket and <code v-pre>{{$this.body}}</code> is that run's ticket. The
            provider, key and model come from the Settings profile above.
          </p>
        </div>

        <!-- Tools the model can call — bound by the plugin internally, so this
             is an informational list only (no workflow ports). -->
        <div class="space-y-1.5 border-t pt-3">
          <div class="flex items-center justify-between">
            <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
              Tools
              <span class="ml-1 font-normal normal-case text-fg-subtle">— called by the model internally</span>
            </label>
            <button
              class="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-soft disabled:opacity-60"
              style="border-color: var(--line-strong)"
              :disabled="mcpLoading"
              title="Connect to the MCP server and load its tools"
              @click="loadMcpTools"
            >
              <Icon name="refresh" :size="13" />
              {{ mcpLoading ? 'Loading…' : mcpCatalog().length ? 'Reload tools' : 'Load tools' }}
            </button>
          </div>

          <p v-if="mcpError" class="text-[12px] text-danger">{{ mcpError }}</p>

          <p v-if="mcpCatalog().length" class="text-[11px] leading-relaxed text-fg-subtle">
            Tick the tools this node may call. Reloading the catalogue never adds a tool to the
            selection, so a restricted node stays restricted.
          </p>

          <label
            v-for="f in mcpCatalog()"
            :key="f.id"
            class="flex cursor-pointer items-start gap-2 rounded-lg border p-2"
          >
            <input
              type="checkbox"
              class="mt-0.5 shrink-0"
              :checked="isToolBound(f.name)"
              @change="toggleTool(f.name)"
            />
            <span class="min-w-0 flex-1">
              <span class="flex items-center gap-2">
                <Icon name="node-mcp" :size="13" class="shrink-0 text-fg-subtle" />
                <span class="min-w-0 flex-1 truncate font-mono text-xs text-fg">{{ f.name }}</span>
              </span>
              <span
                v-if="f.description"
                class="mt-0.5 block text-[11px] leading-relaxed text-fg-muted"
              >{{ f.description }}</span>
            </span>
          </label>

          <p
            v-if="mcpCatalog().length && functions().length === 0"
            class="rounded-lg border border-danger bg-danger-soft p-2 text-[11px] leading-relaxed"
          >
            <strong>Nothing ticked — every tool is bound.</strong> The plugin reads an empty selection
            as &ldquo;bind everything the server advertises&rdquo;, so the model can call all
            {{ mcpCatalog().length }} of them. Tick the ones you want to allow to restrict it.
          </p>

          <p v-if="mcpCatalog().length === 0" class="text-[11px] text-fg-subtle">
            No tools loaded yet — set the server above and click <em>Load tools</em>, then tick the
            ones the model may call.
          </p>
        </div>
      </template>

      <!-- Tool-only: pick one tool and set its arguments (call_tool, no LLM) -->
      <template v-else>
        <div class="space-y-1.5 border-t pt-3">
          <div class="flex items-center justify-between">
            <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Tool to call</label>
            <button
              class="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-soft disabled:opacity-60"
              style="border-color: var(--line-strong)"
              :disabled="mcpLoading"
              title="Connect to the MCP server and load its tools"
              @click="loadMcpTools"
            >
              <Icon name="refresh" :size="13" />
              {{ mcpLoading ? 'Loading…' : mcpCatalog().length ? 'Reload tools' : 'Load tools' }}
            </button>
          </div>

          <p v-if="mcpError" class="text-[12px] text-danger">{{ mcpError }}</p>

          <select v-model="mcpTool" class="input text-xs">
            <option value="">{{ mcpCatalog().length ? '— select a tool —' : 'No tools loaded' }}</option>
            <option v-for="f in mcpCatalog()" :key="f.id" :value="f.name">{{ f.title || f.name }}</option>
          </select>
          <p v-if="selectedMcpFn?.description" class="text-[11px] leading-relaxed text-fg-muted">
            {{ selectedMcpFn.description }}
          </p>
          <p v-if="mcpCatalog().length === 0" class="text-[11px] text-fg-subtle">
            No tools loaded yet — set the server above and click <em>Load tools</em>, then pick the
            tool this node calls.
          </p>
        </div>

        <!-- Arguments for the selected tool: a form generated from its inputSchema
             (inspector-style), with a raw-JSON escape hatch. Schema-less tools
             only get the JSON editor. -->
        <div v-if="mcpTool" class="space-y-1.5 border-t pt-3">
          <div class="flex items-center justify-between">
            <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Arguments</label>
            <div v-if="mcpToolSchema" class="flex overflow-hidden rounded border" style="border-color: var(--line-strong)">
              <button
                v-for="v in (['form', 'json'] as const)"
                :key="v"
                class="px-2 py-0.5 text-[11px] font-medium transition-colors"
                :style="mcpArgsView === v
                  ? { background: 'var(--accent)', color: 'var(--accent-fg)' }
                  : { color: 'var(--fg-muted)' }"
                @click="mcpArgsView = v"
              >
                {{ v === 'form' ? 'Form' : 'JSON' }}
              </button>
            </div>
          </div>

          <!-- Generated form (tool has a usable inputSchema) -->
          <template v-if="mcpToolSchema && mcpArgsView === 'form'">
            <JsonSchemaForm
              :schema="mcpToolSchema"
              :model-value="mcpArgs"
              @update:model-value="onMcpArgsFormUpdate"
            />
            <p class="text-[11px] leading-relaxed text-fg-subtle">
              Built from the tool's input schema. Text values may embed
              <code v-pre>{{$.path}}</code> context variables.
            </p>
          </template>

          <!-- Raw JSON (explicit toggle, or no schema to build a form from) -->
          <template v-else>
            <CodeEditor
              :model-value="mcpArgsText"
              language="json"
              inline
              wrap
              placeholder='{ "query": "{{input}}" }'
              @update:model-value="onMcpArgsInput"
            />
            <p v-if="mcpArgsError" class="text-[12px] text-danger">Invalid JSON: {{ mcpArgsError }}</p>
            <p class="text-[11px] leading-relaxed text-fg-subtle">
              JSON arguments passed to <code>call_tool</code>, matching the tool's input schema. Values
              may embed <code v-pre>{{$.path}}</code> context variables.
            </p>
          </template>
        </div>
      </template>
    </template>

    <!-- ================= HTTP ================= -->
    <template v-else-if="isHttp">
      <!-- Method + URL -->
      <div class="space-y-2">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Request</label>
        <div class="flex gap-2">
          <select v-model="httpMethod" class="input w-28 text-xs" title="HTTP method">
            <option v-for="m in HTTP_METHODS" :key="m" :value="m">{{ m }}</option>
          </select>
          <input
            v-model="httpUrl"
            class="input flex-1 font-mono text-xs"
            placeholder="/path or https://api.example.com/path"
          />
        </div>
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          A relative path is joined to the Base URL from the Settings profile above; an absolute URL is
          used as-is. May embed <code v-pre>{{$.path}}</code> context vars.
        </p>
      </div>

      <!-- Query params ({ key, value }[]) -->
      <div class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Query params</label>
          <button
            class="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-soft"
            style="border-color: var(--line-strong)"
            @click="addHttpQuery"
          >
            <Icon name="plus" :size="13" />
            Add
          </button>
        </div>
        <div v-for="(q, i) in httpQuery()" :key="i" class="flex gap-2">
          <input v-model="q.key" class="input flex-1 font-mono text-xs" placeholder="name" />
          <input v-model="q.value" class="input flex-1 font-mono text-xs" placeholder="value / {{$.path}}" />
          <button class="rounded border px-1.5 text-fg-subtle hover:text-danger" style="border-color: var(--line-strong)" title="Remove" @click="removeHttpQuery(i)">
            <Icon name="trash" :size="13" />
          </button>
        </div>
        <p v-if="httpQuery().length === 0" class="text-[11px] text-fg-subtle">No query params.</p>
      </div>

      <!-- Headers ({ key, value }[]) -->
      <div class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Headers</label>
          <button
            class="flex items-center gap-1 rounded border px-1.5 py-0.5 text-[12px] text-accent hover:bg-accent-soft"
            style="border-color: var(--line-strong)"
            @click="addHttpHeader"
          >
            <Icon name="plus" :size="13" />
            Add
          </button>
        </div>
        <div v-for="(h, i) in httpHeaders()" :key="i" class="flex gap-2">
          <input v-model="h.key" class="input flex-1 font-mono text-xs" placeholder="Header-Name" />
          <input v-model="h.value" class="input flex-1 font-mono text-xs" placeholder="value / {{$.path}}" />
          <button class="rounded border px-1.5 text-fg-subtle hover:text-danger" style="border-color: var(--line-strong)" title="Remove" @click="removeHttpHeader(i)">
            <Icon name="trash" :size="13" />
          </button>
        </div>
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          Per-request headers. Default headers and auth come from the Settings profile above.
        </p>
      </div>

      <!-- Request body (methods that carry one) -->
      <div v-if="httpHasBody" class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Body</label>
          <select v-model="httpBodyType" class="input w-24 text-xs" title="Body type — sets the default Content-Type">
            <option v-for="t in HTTP_BODY_TYPES" :key="t.value" :value="t.value">{{ t.label }}</option>
          </select>
        </div>
        <CodeEditor
          :model-value="httpReqBody"
          language="json"
          inline
          wrap
          placeholder='{ "id": "{{$.input.id}}" }'
          @update:model-value="(v: string) => (httpReqBody = v)"
        />
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          The raw request body sent with {{ httpMethod }}. The body type sets a default
          <code>Content-Type</code> ({{ httpBodyType === 'json' ? 'application/json' : httpBodyType === 'form' ? 'application/x-www-form-urlencoded' : 'text/plain' }}) —
          an explicit Content-Type header above wins. May embed <code v-pre>{{$.path}}</code> context vars.
        </p>
      </div>
    </template>

    <!-- ================= AI Decision ================= -->
    <template v-else-if="isDecision">
      <!-- State: the subject the model decides on. -->
      <div class="space-y-1 rounded-lg border p-2">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            State
            <span class="ml-1 font-normal normal-case">— the subject to evaluate</span>
          </span>
          <div class="flex items-center gap-3">
            <PromptExpander v-model="decisionState" label="State" />
            <PromptImporter v-model="decisionState" label="State" />
          </div>
        </div>
        <textarea
          v-model="decisionState"
          rows="4"
          spellcheck="false"
          class="input resize-none font-mono text-xs leading-relaxed"
          placeholder="Customer: {{$.ticket.customer}}&#10;Message: {{$.ticket.text}}"
        />
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          The model reads this block once and answers every question below against it. Keep it to
          what the questions need — accuracy falls as it fills with unrelated content. May embed
          <code v-pre>{{$.path}}</code> context vars; a template that is exactly one
          <code v-pre>{{$.object}}</code> token sends that JSON value as-is. The endpoint, key and
          model come from the Settings profile above.
        </p>
      </div>

      <!-- Evidence: the reference material the decision rests on. The service
           takes no evidence parameter of its own, so these rows are folded into
           the state the node sends. -->
      <div class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            Evidence
            <span class="ml-1 font-normal normal-case text-fg-subtle">— optional chunks the decision rests on</span>
          </label>
          <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addDecisionEvidence">
            <Icon name="plus" :size="13" /> Add
          </button>
        </div>

        <div v-for="(e, ei) in decisionEvidence()" :key="e.id" class="space-y-1 rounded-lg border border-dashed p-2">
          <div class="flex items-center gap-2">
            <input
              v-model="e.source"
              class="input w-40 font-mono text-xs"
              placeholder="source (e.g. contract.pdf)"
              title="Where the chunk came from — a file, a URL, a row id. Travels with the chunk, so an answer can record what decided it."
            />
            <code v-if="e.text" class="truncate text-[10px] text-fg-subtle" title="How a question cites this chunk">
              evidence[{{ ei }}].text
            </code>
            <button
              class="ml-auto shrink-0 rounded-lg p-1 text-fg-subtle hover:bg-danger-soft hover:text-danger"
              @click="removeDecisionEvidence(ei)"
            >
              <Icon name="x" :size="14" />
            </button>
          </div>
          <textarea
            v-model="e.text"
            rows="2"
            spellcheck="false"
            class="input w-full resize-none font-mono text-xs leading-relaxed"
            placeholder="text — the chunk itself, e.g. {{$.retrieved.clause}}"
          />
        </div>

        <p v-if="decisionEvidence().length === 0" class="text-[11px] leading-relaxed text-fg-subtle">
          No evidence — the model decides on the state alone. Add rows to inject retrieved chunks
          (RAG): each <code>text</code> is a template, so point them at a retriever upstream.
        </p>
        <p v-else class="text-[11px] leading-relaxed text-fg-subtle">
          The state is sent as <code v-pre>{ case: &lt;state&gt;, evidence: [&#8230;] }</code>, so a
          question can cite either part by backticked path — <code>`case.problem`</code>,
          <code>`evidence[0].text`</code>. Retrieve and filter first: state and questions share one
          context budget (~64k tokens) and accuracy falls as it fills with material the questions
          do not use.
        </p>
      </div>

      <!-- Questions → output ports -->
      <div class="space-y-1.5 border-t pt-3">
        <div class="flex items-center justify-between">
          <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
            Questions
            <span class="ml-1 font-normal normal-case text-fg-subtle">— each option of a routed question is an outbound port</span>
          </label>
          <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addDecisionQuestion">
            <Icon name="plus" :size="13" /> Add
          </button>
        </div>

        <div v-for="(q, qi) in decisionQuestions()" :key="qi" class="space-y-1.5 rounded-lg border p-2">
          <div class="flex items-center gap-2">
            <input v-model="q.id" class="input w-32 font-mono text-xs" placeholder="id (e.g. category)" />
            <select v-model="q.type" class="input w-28 text-xs" title="Question type" @change="onDecisionTypeChange(q)">
              <option v-for="t in decisionTypeOptions" :key="t.value" :value="t.value">{{ t.label }}</option>
            </select>
            <label
              class="flex items-center gap-1 text-[11px] text-fg-subtle"
              title="On: every option is an output port and the top answer's port fires. Off: the answer is data only."
            >
              <input v-model="q.route" type="checkbox" />
              route
            </label>
            <button
              class="ml-auto shrink-0 rounded-lg p-1.5 text-fg-subtle hover:bg-danger-soft hover:text-danger"
              @click="removeDecisionQuestion(qi)"
            >
              <Icon name="x" :size="15" />
            </button>
          </div>
          <textarea
            v-model="q.instructions"
            rows="2"
            class="input w-full text-xs"
            placeholder="instructions — the question the model evaluates the state against (required)"
          />
          <div class="flex items-center gap-2" :title="decisionTypeHint(q.type)">
            <span class="text-[11px] text-fg-subtle">{{ decisionTypeHint(q.type) }}</span>
            <label
              v-if="q.route"
              class="ml-auto flex items-center gap-1 text-[11px] text-fg-subtle"
              title="Optional floor on the top answer's reported confidence — a measure of how decisive the distribution is, not of how often it is right, so re-tune it when you switch the profile to another service. Below it the node routes _exception instead of the answer's port. 0 = off."
            >
              min confidence
              <input
                v-model.number="q.min_confidence"
                type="number"
                min="0"
                max="1"
                step="0.05"
                class="input w-16 text-xs"
              />
            </label>
          </div>

          <!-- References: data the question carries itself, cited by backtick.
               The compiler folds these and the instructions above into the
               API's structured instructions form. -->
          <div class="space-y-1 border-t border-dashed pt-2">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                References
                <span class="ml-1 font-normal normal-case">— data this question cites by `name`</span>
              </span>
              <button class="flex items-center gap-1 text-[12px] text-accent hover:underline" @click="addDecisionReference(q)">
                <Icon name="plus" :size="12" /> Add
              </button>
            </div>
            <div v-for="(r, ri) in decisionReferences(q)" :key="r.id" class="flex items-center gap-2">
              <input
                v-model="r.name"
                class="input w-28 font-mono text-xs"
                placeholder="name"
                title="The backtick handle the instructions cite — e.g. `policy`. Cannot be `question`."
              />
              <input
                v-model="r.value"
                class="input flex-1 font-mono text-xs"
                placeholder="value — e.g. {{$.kb.policy}}"
              />
              <button
                class="shrink-0 rounded-lg p-1 text-fg-subtle hover:bg-danger-soft hover:text-danger"
                @click="removeDecisionReference(q, ri)"
              >
                <Icon name="x" :size="14" />
              </button>
            </div>
            <p v-if="decisionReferences(q).length > 0" class="text-[11px] leading-relaxed text-fg-subtle">
              Cite each in the instructions by backticked name (<code>`policy`</code>). Use this for
              data only this question needs — evidence above is shared by all of them.
            </p>
          </div>

          <!-- Options → the question's declared answers (ports when routed) -->
          <div class="space-y-1.5 border-t pt-2">
            <div class="flex items-center justify-between">
              <span class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">
                {{ q.type === 'score' ? 'Levels' : q.type === 'noul' ? 'Answers' : 'Options' }}
                <span class="ml-1 font-normal normal-case">
                  {{ q.type === 'score' ? '— ordered, lowest first' : q.type === 'noul' ? '— fixed yes / no' : '— one port each' }}
                </span>
              </span>
              <button
                v-if="q.type !== 'noul'"
                class="flex items-center gap-1 text-[12px] text-accent hover:underline"
                @click="addDecisionOption(q)"
              >
                <Icon name="plus" :size="12" /> Add
              </button>
            </div>

            <div v-for="(o, oi) in decisionOptions(q)" :key="o.id" class="space-y-1 rounded-lg border border-dashed p-2">
              <div class="flex items-center gap-2">
                <input
                  v-model="o.name"
                  class="input w-32 font-mono text-xs"
                  :placeholder="q.type === 'score' ? `level ${oi + 1}` : 'name'"
                  :readonly="q.type === 'noul'"
                />
                <code v-if="q.route && q.id && o.name" class="truncate text-[10px] text-fg-subtle" title="Route tag on edges leaving this port">
                  {{ decisionOptionTag(q.id, o.name) }}
                </code>
                <button
                  v-if="q.type !== 'noul'"
                  class="ml-auto shrink-0 rounded-lg p-1 text-fg-subtle hover:bg-danger-soft hover:text-danger"
                  @click="removeDecisionOption(q, oi)"
                >
                  <Icon name="x" :size="14" />
                </button>
              </div>
              <input
                v-model="o.description"
                class="input w-full text-xs"
                placeholder="description — what this option means (the model reads it)"
              />
            </div>

            <p v-if="decisionOptions(q).length === 0" class="text-[11px] text-fg-subtle">
              {{ q.type === 'score' ? 'No levels — add 2 to 10, lowest first.' : 'No options — add the answers this question may return.' }}
            </p>
          </div>
        </div>

        <p v-if="decisionQuestions().length === 0" class="text-[11px] text-fg-subtle">
          No questions — add one and its options become the output ports the model routes through.
        </p>
        <p v-else class="text-[11px] leading-relaxed text-fg-subtle">
          The model returns a probability for <strong>every</strong> option and fires the top
          answer's port (<code>question.option</code>). It cannot answer outside the options you
          declare. On <strong>System One</strong> it also cannot decline — when nothing fits it
          still picks one, so declare an <code>other</code> option where the state may not fit. The
          <strong>Decisions API</strong> may instead <strong>refuse</strong> one question and answer
          the rest, which <code>other</code> cannot prevent: that question has no answer, so a
          routed one takes the exception port below, while one with <strong>route</strong> off lets
          the run finish and is listed under
          <code>{{ '$.' + (String(data().key || '') || 'decision') + '.refused' }}</code>.
          The full distribution lands on this node's output under
          <code>{{ '$.' + (String(data().key || '') || 'decision') + '.answers' }}</code>, so a Rule
          node after it can apply a threshold visibly.
        </p>
        <p v-if="decisionRoutedOptions" class="text-[11px] leading-relaxed text-fg-subtle">
          Routing replaces the node's plain output with these ports, so it also grows an
          <strong>exception</strong> port: the plugin routes there on an API error the profile's
          retries did not fix (a 429, an overload, a 5xx), a missing answer, an answer naming an
          option you did not declare, a <strong>routed</strong> question the model refused
          (Decisions API only), or a confidence below the floor you set. It is
          <strong>all or nothing</strong> — when the exception port fires, no option port does,
          even for questions that answered fine, and the answers collected so far travel with it,
          so the flow continues into whatever you wire there instead of stopping. Edges leaving it
          always carry the <code>{{ EXCEPTION_TAG }}</code> tag.
        </p>
        <p v-if="decisionRoutedOptions" class="text-[11px] leading-relaxed text-fg-subtle">
          Two of those are <strong>decisions</strong>, not failures: a <strong>refusal</strong> and a
          confidence below your floor both mean the node worked and concluded that the exception
          branch is where the flow goes. They do not mark the node failed, and
          <strong>Stop on error</strong> does not stop the run at them — otherwise the floor you set
          would defeat itself, cutting the very branch you drew for it. The other three (an API
          error, a missing answer, an undeclared option) are the model or the service failing to
          deliver: those mark the node failed, so Stop on error still ends the run there. Either way
          <code>code</code> and <code>error</code> land on the node's output for the branch to read.
        </p>
      </div>
    </template>

    <!-- ================= Goto ================= -->
    <template v-else-if="isGoto">
      <!-- Target flow — empty value is this workflow (engine treats blank flowId as self). -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Target workflow</label>
        <select v-model="gotoFlowId" class="input" :disabled="flowsLoading">
          <option value="">{{ flowsLoading ? 'Loading…' : 'This workflow' }}</option>
          <option v-for="f in targetFlows" :key="f.id" :value="f.id">{{ f.title || f.id }}</option>
        </select>
        <p class="text-[11px] text-fg-subtle">
          <template v-if="!gotoFlowId">Jump into a private copy of <em>this</em> flow, then return.</template>
          <template v-else-if="!flowsLoading && targetFlows.length === 0">No other workflows to jump to.</template>
        </p>
      </div>

      <!-- From / End — always shown; for a self-Goto these are nodes on this canvas. -->
      <div class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">From node</label>
        <select v-model="gotoFrom" class="input" :disabled="nodesLoading">
          <option value="">{{ nodesLoading ? 'Loading…' : '— entry node —' }}</option>
          <option v-for="n in targetNodes" :key="n.id" :value="n.id">{{ n.label }}</option>
        </select>
      </div>
      <div class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">End node</label>
        <select v-model="gotoEnd" class="input" :disabled="nodesLoading">
          <option value="">{{ nodesLoading ? 'Loading…' : '— return node —' }}</option>
          <option v-for="n in targetNodes" :key="n.id" :value="n.id">{{ n.label }}</option>
        </select>
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          Control jumps in at <em>From</em> and returns after <em>End</em> to whatever follows this Goto.
        </p>
      </div>
    </template>

    <!-- ================= Continue After (until) ================= -->
    <template v-else-if="isUntil">
      <!-- Mode: a delay unit, or an absolute date/time -->
      <div class="space-y-1.5">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Resume</label>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="opt in UNTIL_UNITS"
            :key="opt.id"
            class="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors"
            :style="untilMode === opt.id
              ? { background: 'var(--accent)', color: 'var(--accent-fg)', borderColor: 'var(--accent)' }
              : { color: 'var(--fg-muted)' }"
            @click="untilMode = opt.id"
          >
            {{ opt.label }}
          </button>
          <button
            class="flex items-center justify-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors"
            :style="untilMode === 'at'
              ? { background: 'var(--accent)', color: 'var(--accent-fg)', borderColor: 'var(--accent)' }
              : { color: 'var(--fg-muted)' }"
            @click="untilMode = 'at'"
          >
            <Icon name="node-until" :size="14" />
            At a date
          </button>
        </div>
      </div>

      <!-- Delay amount (unit modes) -->
      <div v-if="untilMode !== 'at'" class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Amount</label>
        <div class="flex items-center gap-2">
          <input
            v-model.number="untilValue"
            type="number"
            min="0"
            class="input w-28 font-mono text-xs"
            placeholder="0"
          />
          <span class="text-[13px] text-fg-muted">{{ untilMode }} after this node runs</span>
        </div>
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          The flow parks here and a scheduled run resumes its outbound nodes
          {{ untilValue }} {{ untilMode }} after the runtime reaches this node.
        </p>
      </div>

      <!-- Absolute date/time (at mode) -->
      <div v-else class="space-y-1">
        <label class="text-[11px] font-semibold uppercase tracking-wide text-fg-subtle">Date &amp; time</label>
        <input v-model="untilAt" type="datetime-local" class="input font-mono text-xs" />
        <p class="text-[11px] leading-relaxed text-fg-subtle">
          The flow parks here and a scheduled run resumes its outbound nodes at this absolute time.
        </p>
      </div>
    </template>
  </div>
</template>
