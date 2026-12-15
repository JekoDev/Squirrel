import {receivingQuestion} from '../../../packages/domain/src/receiving-question.ts';
import {handlingCommand,type HandlingDraft,type Handling} from '../../../packages/domain/src/handling.ts';
import {Markers} from './Handling.tsx';
import { helpQuestion, shipmentQuestion, valuationQuestion, traceQuestion, stockQuestion } from '@squirrel/domain';
import { useEffect, useState, type FormEvent } from 'react';
import { ApiError, get, patch, post, postWithIdempotency, put } from './api.ts';
import { BrainQuotas } from './BrainQuotas.tsx';
import { type Locale, type MessageKey } from './i18n.ts';
import type { DashboardLayout, DashboardLayoutRevision } from '@squirrel/layouts';
import type { ModuleDescriptor } from '@squirrel/modules/renderers';
import type { WorkflowDefinition, WorkflowStep } from '@squirrel/domain';
import {BrainHistory} from './BrainHistory.tsx';
import { downloadInternalBarcodeSvg, InternalBarcodeSvg } from './internal-barcode.tsx';

type ManagedModule = ModuleDescriptor & {
  enabled: boolean;
  lifecycleState: 'enabled' | 'disabled' | 'not_enabled' | 'version_changed';
  stateVersion: number;
  recordedVersion: string | null;
  inUse: boolean;
  requiredByEnabledModule: boolean;
};
type WorkflowRecord = WorkflowDefinition & { active: boolean; version: number; createdAt?: string; updatedAt: string };

function PageHeading({ eyebrow, title, subtitle }: { eyebrow?: string; title: string; subtitle: string }) {
  return <div className="page-heading"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1><p>{subtitle}</p></div></div>;
}
type BrainStatus = { status: 'not_configured' | 'misconfigured' | 'ready'; providerId: string | null; model: string | null; remote: boolean; destination?:string; profile?:string; historyDays?:number };
type BrainProviderKind = 'openai-compatible' | 'ollama';
type BrainLocalConfiguration = { providerKind: BrainProviderKind; baseUrl: string; model: string };
type BrainConfiguration = {
  historyDays?:number;
  remoteChoices:Array<{profile:string;model:string;providerKind:string;origin:string;destination:string}>;
  source: 'environment' | 'tenant';
  localConfiguration: BrainLocalConfiguration | null;
  active: BrainStatus;
  environment: BrainStatus;
};
type BrainCheckResult = {
  status: 'not_configured' | 'ready' | 'failed';
  remote: boolean;
  providerId: string | null;
  model: string | null;
  connected: boolean;
  toolCalling: boolean;
  durationMs: number;
  errorCode?: string;
};
type BrainLayoutProposal = { expectedVersion: number; layout: DashboardLayout };
type BrainWorkflowProposal = { definition: WorkflowDefinition };
type BrainInternalBarcodeProposal = { productId: string; sku: string; productName: string; expectedVersion: number; currentInternalBarcode: null; internalBarcode: string };
type BrainProductCreateProposal = { sku: string; name: string; category: string; uom: string; reorderPoint: string; safetyStock: string; maxStock?: string; trackingMode: 'none' | 'lot' | 'serial'; rotationPolicy: 'fefo' | 'fifo' | 'lifo'; tags?: string[] };
type BrainProductUpdateProposal = { productId: string; sku: string; expectedVersion: number; current: { name: string; category: string; reorderPoint: string; safetyStock: string; maxStock?: string; rotationPolicy: 'fefo' | 'fifo' | 'lifo'; tags?: string[] }; changes: { name?: string; category?: string; tags?: string[]; reorderPoint?: string; safetyStock?: string; maxStock?: string | null; rotationPolicy?: 'fefo' | 'fifo' | 'lifo' } };
type BrainUserCreateProposal = { username: string; displayName: string; role: AuthUserRole; warehouseGrants: Array<{ warehouseId: string; warehouseCode: string; warehouseName: string; accessLevel: 'view' | 'edit' }> };
type BrainOrderCreateProposal = { customerId: string; customerName: string; warehouseId: string; warehouseCode: string; warehouseName: string; lines: Array<{ sku: string; productName: string; uom: string; quantity: string }> };
type BrainOrderCancelProposal = { orderId: string; orderNumber: string; customerName: string; warehouseId: string; warehouseCode: string; warehouseName: string; lines: Array<{ sku: string; productName: string; uom: string; ordered: string; reserved: string }> };
type BrainPurchaseOrderCreateProposal = { supplierId: string; supplierName: string; warehouseId: string; warehouseCode: string; warehouseName: string; expectedDate: string | null; lines: Array<{ sku: string; productName: string; uom: string; quantity: string }> };
type BrainPurchaseOrderCancelProposal = { purchaseOrderId: string; orderNumber: string; supplierName: string; warehouseId: string; warehouseCode: string; warehouseName: string; status: 'open' | 'partially_received'; expectedVersion: number; lines: Array<{ sku: string; productName: string; uom: string; ordered: string; received: string; outstanding: string }> };
type OrderCreationResult = { orderNumber: string; status: 'reserved' | 'backordered' };
type OrderCancellationResult = { orderNumber: string; status: 'cancelled'; releasedReservationCount: number; committed: boolean };
type PurchaseOrderCreationResult = { orderNumber: string };
type PurchaseOrderCancellationResult = { orderNumber: string; status: 'cancelled' };
type AuthUserRole = 'admin' | 'warehouse_manager' | 'operator' | 'viewer';
type AssistantMessage = { id: string; role: 'user' | 'assistant'; content: string; tools?: string[]; localOnly?: boolean; destination?:string|undefined };

function summarizeWorkflowTrigger(trigger: WorkflowDefinition['trigger'], t: (key: MessageKey) => string): string {
  if ('eventType' in trigger) return `${t('workflowEventTrigger')}: ${trigger.eventType}`;
  if (trigger.type === 'interval') return `${t('workflowIntervalTrigger')}: ${trigger.everyMinutes} min`;
  return `${t('workflowCronTrigger')}: ${trigger.expression}${trigger.timeZone ? ` · ${trigger.timeZone}` : ''}`;
}

function summarizeWorkflowStep(step: WorkflowStep, t: (key: MessageKey) => string): string {
  if (step.kind === 'condition') {
    const operatorKeys: Record<typeof step.operator, MessageKey> = {
      equals: 'workflowCompareEquals', not_equals: 'workflowCompareNotEquals', greater_than: 'workflowCompareGreater',
      greater_or_equal: 'workflowCompareAtLeast', less_than: 'workflowCompareLess', less_or_equal: 'workflowCompareAtMost', contains: 'workflowCompareContains',
    };
    return `${step.field} ${t(operatorKeys[step.operator])} ${step.value === null ? t('workflowNull') : String(step.value)}`;
  }
  if (step.kind === 'approval') return `${step.message} · ${t('workflowExpiresAfter')}: ${step.expiresAfterMinutes}`;
  if (step.kind === 'brain_rewrite') return t('flowBrainHint');
  if (step.kind === 'email_send') return t('flowConfirmRequired');
  if (step.kind === 'email_draft') return [step.recipient,step.subject,step.message].join(' · ');
  const severityKeys: Record<typeof step.severity, MessageKey> = {
    info: 'workflowSeverityInfo', notice: 'workflowSeverityNotice', warning: 'workflowSeverityWarning', critical: 'workflowSeverityCritical',
  };
  return `${step.title} · ${t(severityKeys[step.severity])} · ${step.message}`;
}

export function AssistantPage({ t, locale, isAdmin, canManageCatalog, modules, onRefresh }: { t: (key: MessageKey) => string; locale: Locale; isAdmin: boolean; canManageCatalog: boolean; modules: ManagedModule[]; onRefresh?: () => void }) {
  const [status, setStatus] = useState<BrainStatus | null>(null);
  const [brainCheck, setBrainCheck] = useState<BrainCheckResult | null>(null);
  const [brainCheckError, setBrainCheckError] = useState('');
  const [checkingBrain, setCheckingBrain] = useState(false);
  const [confirmRemoteTest, setConfirmRemoteTest] = useState(false);
  const [brainConfiguration, setBrainConfiguration] = useState<BrainConfiguration | null>(null);
  const [providerKind, setProviderKind] = useState<BrainProviderKind>('ollama');
  const [providerBaseUrl, setProviderBaseUrl] = useState('http://127.0.0.1:11434');
  const [providerModel, setProviderModel] = useState('qwen3');
  const [savingProvider, setSavingProvider] = useState(false);
  const [confirmRemoteReset, setConfirmRemoteReset] = useState(false);
  const [destination,setDestination]=useState('');
  const [remoteConsent,setRemoteConsent]=useState(false);
  const choice=brainConfiguration?.remoteChoices?.find(c=>c.destination===destination);
  const [providerSettingsError, setProviderSettingsError] = useState('');
  const [providerSettingsNotice, setProviderSettingsNotice] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [proposal, setProposal] = useState<BrainLayoutProposal | null>(null);
  const [savingProposal, setSavingProposal] = useState(false);
  const [proposalNotice, setProposalNotice] = useState('');
  const [workflowProposal, setWorkflowProposal] = useState<BrainWorkflowProposal | null>(null);
  const [savingWorkflowProposal, setSavingWorkflowProposal] = useState(false);
  const [internalBarcodeProposal, setInternalBarcodeProposal] = useState<BrainInternalBarcodeProposal | null>(null);
  const [handlingProposal,setHandlingProposal]=useState<HandlingDraft|null>(null);
  const [savingHandling,setSavingHandling]=useState(false);
  const [savingInternalBarcode, setSavingInternalBarcode] = useState(false);
  const [productCreateProposal, setProductCreateProposal] = useState<BrainProductCreateProposal | null>(null);
  const [savingProductCreateProposal, setSavingProductCreateProposal] = useState(false);
  const [productUpdateProposal, setProductUpdateProposal] = useState<BrainProductUpdateProposal | null>(null);
  const [savingProductUpdateProposal, setSavingProductUpdateProposal] = useState(false);
  const [userCreateProposal, setUserCreateProposal] = useState<BrainUserCreateProposal | null>(null);
  const [userCreatePassword, setUserCreatePassword] = useState('');
  const [userCreatePasswordConfirmation, setUserCreatePasswordConfirmation] = useState('');
  const [confirmAdminUserCreation, setConfirmAdminUserCreation] = useState(false);
  const [savingUserCreateProposal, setSavingUserCreateProposal] = useState(false);
  const [orderCreateProposal, setOrderCreateProposal] = useState<BrainOrderCreateProposal | null>(null);
  const [orderCreateRequestKey, setOrderCreateRequestKey] = useState('');
  const [savingOrderCreateProposal, setSavingOrderCreateProposal] = useState(false);
  const [orderCancelProposal, setOrderCancelProposal] = useState<BrainOrderCancelProposal | null>(null);
  const [orderCancelRequestKey, setOrderCancelRequestKey] = useState('');
  const [savingOrderCancelProposal, setSavingOrderCancelProposal] = useState(false);
  const [purchaseOrderCreateProposal, setPurchaseOrderCreateProposal] = useState<BrainPurchaseOrderCreateProposal | null>(null);
  const [purchaseOrderCreateRequestKey, setPurchaseOrderCreateRequestKey] = useState('');
  const [savingPurchaseOrderCreateProposal, setSavingPurchaseOrderCreateProposal] = useState(false);
  const [purchaseOrderCancelProposal, setPurchaseOrderCancelProposal] = useState<BrainPurchaseOrderCancelProposal | null>(null);
  const [purchaseOrderCancelRequestKey, setPurchaseOrderCancelRequestKey] = useState('');
  const [savingPurchaseOrderCancelProposal, setSavingPurchaseOrderCancelProposal] = useState(false);

  useEffect(() => {
    let mounted = true;
    if(!isAdmin) void get<BrainStatus>('/brain/status').then((current) => { if (mounted) setStatus(current); })
      .catch((issue) => { if (mounted) setError(issue instanceof Error ? issue.message : t('brainStatusError')); });
    if (isAdmin) void get<BrainConfiguration>('/brain/configuration').then((current) => {
      if (!mounted) return;
      setBrainConfiguration(current);
      setStatus(current.active);
      setDestination(current.active.destination??'');
      setRemoteConsent(false);
      if (current.localConfiguration) {
        setProviderKind(current.localConfiguration.providerKind);
        setProviderBaseUrl(current.localConfiguration.baseUrl);
        setProviderModel(current.localConfiguration.model);
      }
    }).catch(() => { if (mounted) setProviderSettingsError(t('brainProviderLoadFailed')); });
    return () => { mounted = false; };
  }, [t, isAdmin]);

  const clearConversationAfterProviderChange = () => {
    setDestination('');
    setRemoteConsent(false);
    setConfirmRemoteReset(false);
    setBrainCheckError('');
    setError('');
    setMessages([]);
    setDraft('');
    setProposal(null);
    setWorkflowProposal(null);
    setInternalBarcodeProposal(null);
    setHandlingProposal(null);
    setProductCreateProposal(null);
    setProductUpdateProposal(null);
    setUserCreateProposal(null);
    setUserCreatePassword('');
    setUserCreatePasswordConfirmation('');
    setConfirmAdminUserCreation(false);
    setOrderCreateProposal(null);
    setOrderCreateRequestKey('');
    setOrderCancelProposal(null);
    setOrderCancelRequestKey('');
    setPurchaseOrderCreateProposal(null);
    setPurchaseOrderCreateRequestKey('');
    setPurchaseOrderCancelProposal(null);
    setPurchaseOrderCancelRequestKey('');
    setBrainCheck(null);
    setConfirmRemoteTest(false);
    setProposalNotice('');
  };

  const saveRemoteProvider=async()=>{
    if(!isAdmin||!choice||!remoteConsent||savingProvider||loading||checkingBrain)return;
    setSavingProvider(true);
    setProviderSettingsError('');
    setProviderSettingsNotice('');
    try{
      const current=await put<BrainConfiguration>('/brain/configuration/remote',{destination,confirmRemote:true});
      setBrainConfiguration(current);
      setStatus(current.active);
      clearConversationAfterProviderChange();
      setDestination(current.active.destination??'');
      setProviderSettingsNotice(locale==='de'?'Externes Modell aktiviert.':'External model activated.');
    }catch{setProviderSettingsError(t('brainProviderSaveFailed'));}
    finally{setSavingProvider(false);}
  };

  const saveLocalProvider = async () => {
    if (!isAdmin || savingProvider || loading) return;
    setSavingProvider(true);
    setProviderSettingsError('');
    setProviderSettingsNotice('');
    try {
      const current = await put<BrainConfiguration>('/brain/configuration/local', {
        providerKind, baseUrl: providerBaseUrl.trim(), model: providerModel.trim(),
      });
      setBrainConfiguration(current);
      setStatus(current.active);
      clearConversationAfterProviderChange();
      setProviderSettingsNotice(t('brainProviderSaved'));
    } catch (issue) {
      setProviderSettingsError(issue instanceof ApiError && issue.code === 'AI_PROVIDER_CONFIG_INVALID'
        ? issue.message : t('brainProviderSaveFailed'));
    } finally { setSavingProvider(false); }
  };

  const resetProviderToEnvironment = async () => {
    if (!isAdmin || savingProvider || loading || !brainConfiguration || brainConfiguration.source !== 'tenant'
      || (brainConfiguration.environment.remote && !confirmRemoteReset)) return;
    setSavingProvider(true);
    setProviderSettingsError('');
    setProviderSettingsNotice('');
    try {
      const current = await post<BrainConfiguration>('/brain/configuration/reset',
        brainConfiguration.environment.remote ? { confirmRemote: true } : {});
      setBrainConfiguration(current);
      setStatus(current.active);
      setConfirmRemoteReset(false);
      clearConversationAfterProviderChange();
      setProviderSettingsNotice(t('brainProviderResetDone'));
    } catch {
      setProviderSettingsError(t('brainProviderResetFailed'));
    } finally { setSavingProvider(false); }
  };

  const checkBrainProvider = async () => {
    if (!isAdmin || status?.status !== 'ready' || checkingBrain || (status.remote && !confirmRemoteTest)) return;
    setCheckingBrain(true);
    setBrainCheck(null);
    setBrainCheckError('');
    try {
      const result = await post<BrainCheckResult>('/brain/check', status.remote ? { confirmRemote: true,destination:status.destination } : {});
      setBrainCheck(result);
    } catch {
      setBrainCheckError(t('brainCheckRequestFailed'));
    } finally {
      setCheckingBrain(false);
      setConfirmRemoteTest(false);
    }
  };

  const recent = messages.slice(-8);
  const localHistory = recent.slice(recent.reduce((start,item,i)=>item.localOnly && !item.tools?.includes('help.search') && item.content.length<=1000 ? start : i+1,0));
  const localOnly = receivingQuestion(draft)!==null || handlingCommand(draft)!==null || helpQuestion(draft)!==null ||
    stockQuestion(draft,locale,localHistory)!==null || traceQuestion(draft,locale,localHistory)!==null ||
    valuationQuestion(draft,locale,localHistory) !== null || shipmentQuestion(draft.trim(), localHistory, locale) !== null;
  const canSend = !savingHandling && !loading && (localOnly || status?.status === 'ready') && draft.trim().length > 0;
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const message = draft.trim();
    if (!canSend) return;
    setDraft('');
    setError('');
    setProposal(null);
    setWorkflowProposal(null);
    setInternalBarcodeProposal(null);
    setHandlingProposal(null);
    setProductCreateProposal(null);
    setProductUpdateProposal(null);
    setUserCreateProposal(null);
    setOrderCreateProposal(null);
    setOrderCreateRequestKey('');
    setOrderCancelProposal(null);
    setOrderCancelRequestKey('');
    setPurchaseOrderCreateProposal(null);
    setPurchaseOrderCreateRequestKey('');
    setPurchaseOrderCancelProposal(null);
    setPurchaseOrderCancelRequestKey('');
    setUserCreatePassword('');
    setUserCreatePasswordConfirmation('');
    setConfirmAdminUserCreation(false);
    setProposalNotice('');
    const messageId=crypto.randomUUID();
    setMessages((current) => [...current, { id: messageId, role: 'user', content: message, localOnly,destination:status?.destination }]);
    setLoading(true);
    try {
      const response = await post<
        | { status: 'answered'; renderer?: string; answer: string; usedTools: string[]; layoutProposal?: BrainLayoutProposal; workflowProposal?: BrainWorkflowProposal; handlingProposal?: HandlingDraft; internalBarcodeProposal?: BrainInternalBarcodeProposal; productCreateProposal?: BrainProductCreateProposal; productUpdateProposal?: BrainProductUpdateProposal; userCreateProposal?: BrainUserCreateProposal; orderCreateProposal?: BrainOrderCreateProposal; orderCancelProposal?: BrainOrderCancelProposal; purchaseOrderCreateProposal?: BrainPurchaseOrderCreateProposal; purchaseOrderCancelProposal?: BrainPurchaseOrderCancelProposal }
        | { status: 'not_configured' | 'misconfigured'; answer: null; usedTools: string[] }
      >('/brain/assist', {
        message,
        locale,
        // Never forward a local report or trace reply to a model on a later turn.
        localOnly,
        ...(!localOnly&&status?.remote?{destination:status.destination,historyDays:status.historyDays??0}:{}),
        history: (localOnly ? localHistory : messages.slice(messages.reduce((start, item, i) =>
          item.localOnly || item.destination!==status?.destination ? i + 1 : start, 0)).slice(-8)).map(({ role, content }) => ({ role, content })),
      });
      if (response.status !== 'answered') {
        const unavailableStatus = response.status;
        setStatus((current) => current ? { ...current, status: unavailableStatus } : current);
        return;
      }
      const answer = response.answer;
      const usedTools = response.usedTools;
      setProposal(isAdmin ? response.layoutProposal ?? null : null);
      setWorkflowProposal(isAdmin ? response.workflowProposal ?? null : null);
      setInternalBarcodeProposal(canManageCatalog ? response.internalBarcodeProposal ?? null : null);
      setHandlingProposal(canManageCatalog && localOnly ? response.handlingProposal ?? null : null);
      setProductCreateProposal(canManageCatalog ? response.productCreateProposal ?? null : null);
      setProductUpdateProposal(canManageCatalog ? response.productUpdateProposal ?? null : null);
      setUserCreateProposal(isAdmin ? response.userCreateProposal ?? null : null);
      setOrderCreateProposal(response.orderCreateProposal ?? null);
      setOrderCreateRequestKey(response.orderCreateProposal ? crypto.randomUUID() : '');
      setOrderCancelProposal(response.orderCancelProposal ?? null);
      setOrderCancelRequestKey(response.orderCancelProposal ? crypto.randomUUID() : '');
      setPurchaseOrderCreateProposal(response.purchaseOrderCreateProposal ?? null);
      setPurchaseOrderCreateRequestKey(response.purchaseOrderCreateProposal ? crypto.randomUUID() : '');
      setPurchaseOrderCancelProposal(response.purchaseOrderCancelProposal ?? null);
      setPurchaseOrderCancelRequestKey(response.purchaseOrderCancelProposal ? crypto.randomUUID() : '');
      setUserCreatePassword('');
      setUserCreatePasswordConfirmation('');
      setConfirmAdminUserCreation(false);
      setProposalNotice('');
      if (!answer) throw new Error(t('brainRequestError'));
      setMessages((current) => [...current, { id: crypto.randomUUID(), role: 'assistant', content: answer, tools: usedTools,destination:status?.destination, localOnly: localOnly || response.renderer==='trace-choice' || response.renderer==='stock-choice' }]);
    } catch (issue) {
      if(issue instanceof ApiError && issue.status===403 && receivingQuestion(message)){
        setError(locale==='de'?'Lager nicht verfügbar. Prüfe das Lagerkürzel und deine Leserechte.':'Warehouse unavailable. Check the code and your view access.');
        return;
      }
      if(issue instanceof ApiError && issue.status===403 && handlingCommand(message)){
        setError(locale==='de'?'Du brauchst Katalogrechte und Schreibzugriff auf alle Lager.':'Catalog management and edit access to all warehouses are required.');
        return;
      }
      if(issue instanceof ApiError&&issue.code&&['AI_REMOTE_FORBIDDEN','AI_QUOTA_EXCEEDED','AI_PROVIDER_CHANGED'].includes(issue.code)){
        setMessages(current=>current.filter(item=>item.id!==messageId));
        setDraft(message);
      }
      if(issue instanceof ApiError&&issue.code==='AI_REMOTE_FORBIDDEN'){
        setError(locale==='de'?'Bitte einen Admin um Freigabe für dieses Modell. Die lokale Hilfe bleibt verfügbar.':'Ask an admin to enable this model. Local help remains available.');
        return;
      }
      if(issue instanceof ApiError&&issue.code==='AI_QUOTA_EXCEEDED'){
        setError(locale==='de'?'Dein Restkontingent reicht für diese Anfrage nicht aus. Versuche eine kürzere Nachricht in einem neuen Chat.':'This exceeds your remaining tokens. Try a shorter message in a new chat.');
        return;
      }
      if(issue instanceof ApiError&&issue.code==='AI_PROVIDER_CHANGED'){
        setError(locale==='de'?'Anbieter geändert. Squirrel Brain neu öffnen und das Ziel prüfen.':'Provider changed. Reopen Squirrel Brain and review the destination.');
        return;
      }
      if (issue instanceof ApiError && issue.code === 'RECALL_TRACE_NOT_FOUND') {
        setError(t('recallTraceNotFound'));
        return;
      }
      if (issue instanceof ApiError && issue.code === 'AI_UNSTRUCTURED_TOOL_CALL') {
        setError(t('brainIncompleteRead'));
        return;
      }
      if (issue instanceof ApiError && issue.code === 'LOCAL_CONTEXT_EXPIRED') {
        setError(t('localContextExpired'));
        return;
      }
      const productSkuConflict = issue instanceof ApiError && issue.code === 'SKU_TAKEN';
      const invalidProposal = issue instanceof ApiError && [
        'AI_TOOL_ARGUMENTS_INVALID', 'AI_TOOL_NOT_ALLOWED', 'AI_PLAN_LIMIT', 'LAYOUT_SCHEMA_INVALID',
        'LAYOUT_MODULE_UNAVAILABLE', 'LAYOUT_WIDGET_CONFIG_INVALID', 'LAYOUT_INSTANCE_DUPLICATE',
        'LAYOUT_WIDGET_BOUNDS', 'LAYOUT_WIDGET_OVERLAP', 'MODULE_NOT_ENABLED', 'WORKFLOW_DEFINITION_INVALID',
        'PRODUCT_NOT_FOUND', 'PRODUCT_INTERNAL_BARCODE_EXISTS', 'INTERNAL_BARCODE_GENERATION_FAILED', 'SKU_TAKEN', 'NO_PRODUCT_CHANGE', 'WAREHOUSE_NOT_FOUND', 'WAREHOUSE_SHIPPING_LOCATION_REQUIRED', 'WAREHOUSE_RECEIVING_LOCATION_REQUIRED', 'CUSTOMER_NOT_FOUND', 'CUSTOMER_INACTIVE', 'SUPPLIER_NOT_FOUND', 'USERNAME_TAKEN',
        'ORDER_NOT_FOUND', 'ORDER_NOT_CANCELLABLE', 'ORDER_HAS_SHIPPED_STOCK', 'ORDER_HAS_PICKED_STOCK',
        'PURCHASE_ORDER_NOT_FOUND', 'PURCHASE_ORDER_CANCELLED', 'PURCHASE_ORDER_RECEIVED', 'PURCHASE_ORDER_STATE_CHANGED',
        'PURCHASE_ORDER_VERSION_CONFLICT',
      ].includes(issue.code ?? '');
      const isWorkflowRequest = /(workflow|automation|automate|automatisierung|automatisier|ablauf)/i.test(message);
      const isBarcodeRequest = /(barcode|strichcode|internal code|squirrel code|interner code)/i.test(message);
      const isProductUpdateRequest = /(change|edit|update|rename|modify|adjust|set|setz|ändere|änder|aender|bearbeit|aktualisier|umbenenn|anpass).*(product|item|article|produkt|artikel)/i.test(message);
      const isProductCreateRequest = /(create|add|make|new|neu|erstelle|erstell|erzeug|anleg|lege|leg|mach|hinzufueg).*(product|item|article|produkt|artikel)/i.test(message);
      const isUserCreateRequest = /(create|add|make|invite|register|erstelle|erstell|anleg|lege|leg|hinzufueg|hinzufüg|einstell).*(user(?:konto)?|user account|account|employee|staff|nutzerkonto|benutzerkonto|nutzer|benutzer|konto|mitarbeiterkonto|mitarbeiter)/i.test(message);
      const isOrderCreateRequest = /(create|make|place|new|erstelle|erstell|erzeug|anleg|lege|leg|mach|hinzufueg|hinzufüg).*(order|sales order|customer order|auftrag|kundenauftrag)/i.test(message)
        && !/(purchase|supplier|einkauf|lieferbestell)/i.test(message);
      const isPurchaseOrderCreateRequest = /(create|make|place|new|erstelle|erstell|erzeug|anleg|lege|leg|mach|hinzufueg|hinzufüg|bestell).*(purchase order|supplier|purchase|einkauf|lieferbestell|lieferant|bestellauftrag|bestellung)/i.test(message)
        && !/(where|how|wo|wie|customer order|sales order|kundenauftrag)/i.test(message);
      const isOrderCancelRequest = /(cancel|void|stornier|abbrech|annullier).*(SO-[A-Za-z0-9]{8})/i.test(message);
      const isPurchaseOrderCancelRequest = /(cancel|void|stornier|abbrech|annullier).*(PO-[A-Za-z0-9]{8})/i.test(message);
      const productUpdateNoChange = issue instanceof ApiError && issue.code === 'NO_PRODUCT_CHANGE';
      const userNameConflict = issue instanceof ApiError && issue.code === 'USERNAME_TAKEN';
      setError(productSkuConflict ? t('brainProductConflict') : userNameConflict ? t('brainUserConflict') : invalidProposal ? t(isPurchaseOrderCancelRequest ? 'brainPurchaseOrderCancelInvalid' : isOrderCancelRequest ? 'brainOrderCancelInvalid' : isPurchaseOrderCreateRequest ? 'brainPurchaseOrderInvalid' : isOrderCreateRequest ? 'brainOrderInvalid' : isBarcodeRequest ? 'brainBarcodeInvalid' : isUserCreateRequest ? 'brainUserInvalid' : isProductUpdateRequest ? productUpdateNoChange ? 'brainProductUpdateNoChange' : 'brainProductUpdateInvalid' : isProductCreateRequest ? 'brainProductInvalid' : isWorkflowRequest ? 'brainWorkflowInvalid' : 'brainLayoutInvalid') : issue instanceof Error ? issue.message : t('brainRequestError'));
    } finally {
      setLoading(false);
    }
  };

  const saveProposal = async () => {
    if (!isAdmin || !proposal || savingProposal) return;
    setSavingProposal(true); setError(''); setProposalNotice('');
    try {
      await put<DashboardLayoutRevision>('/dashboard/layout', proposal);
      setProposal(null);
      setProposalNotice(t('brainLayoutSaved'));
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && ['LAYOUT_VERSION_CONFLICT', 'MODULE_NOT_ENABLED'].includes(issue.code ?? '');
      if (staleProposal) setProposal(null);
      setError(staleProposal ? t('brainLayoutConflict') : t('brainLayoutSaveFailed'));
    } finally { setSavingProposal(false); }
  };

  const saveWorkflowProposal = async () => {
    if (!isAdmin || !workflowProposal || savingWorkflowProposal) return;
    setSavingWorkflowProposal(true); setError(''); setProposalNotice('');
    try {
      await post<WorkflowRecord>('/workflows', { definition: workflowProposal.definition, active: false });
      setWorkflowProposal(null);
      setProposalNotice(t('brainWorkflowSaved'));
      onRefresh?.();
    } catch {
      setError(t('brainWorkflowSaveFailed'));
    } finally { setSavingWorkflowProposal(false); }
  };

  const saveHandling=async()=>{
    if(!canManageCatalog || !handlingProposal || savingHandling)return;
    const {productId,lotId,markers,expectedVersion}=handlingProposal;
    setSavingHandling(true);
    setError('');
    try{
      const result=await put<Handling>('/products/'+encodeURIComponent(productId)+'/handling',
        {markerVersion:expectedVersion,markers,...(lotId?{lotId}:{})});
      if(result.markerVersion!==expectedVersion+1 || result.markers.join()!==markers.join())throw Error('Unexpected marker state');
      setProposalNotice(locale==='de'?'Kennzeichnungen gespeichert.':'Markers saved.');
    }catch(issue){
      const stale=issue instanceof ApiError && issue.code==='CATALOG_VERSION_CONFLICT';
      setError(stale?(locale==='de'?'Kennzeichnungen wurden geändert. Fordere einen neuen Entwurf an.':'Markers changed. Request a new draft.')
        :(locale==='de'?'Speicherung nicht bestätigt. Prüfe den Bestand.':'Save not confirmed. Check Inventory.'));
    }finally{
      setHandlingProposal(null);
      setSavingHandling(false);
      onRefresh?.();
    }
  };

  const saveInternalBarcodeProposal = async () => {
    if (!canManageCatalog || !internalBarcodeProposal || savingInternalBarcode) return;
    setSavingInternalBarcode(true); setError(''); setProposalNotice('');
    try {
      await patch(`/products/${encodeURIComponent(internalBarcodeProposal.productId)}`, {
        version: internalBarcodeProposal.expectedVersion,
        internalBarcode: internalBarcodeProposal.internalBarcode,
      });
      setInternalBarcodeProposal(null);
      setProposalNotice(t('brainBarcodeSaved'));
      onRefresh?.();
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && ['CATALOG_VERSION_CONFLICT', 'INTERNAL_BARCODE_TAKEN', 'INTERNAL_BARCODE_IMMUTABLE'].includes(issue.code ?? '');
      if (staleProposal) { setInternalBarcodeProposal(null); onRefresh?.(); }
      setError(staleProposal ? t('brainBarcodeConflict') : t('brainBarcodeSaveFailed'));
    } finally { setSavingInternalBarcode(false); }
  };

  const saveProductCreateProposal = async () => {
    if (!canManageCatalog || !productCreateProposal || savingProductCreateProposal) return;
    setSavingProductCreateProposal(true); setError(''); setProposalNotice('');
    try {
      await post('/products', productCreateProposal);
      setProductCreateProposal(null);
      setProposalNotice(t('brainProductSaved'));
      onRefresh?.();
    } catch (issue) {
      const skuTaken = issue instanceof ApiError && issue.code === 'SKU_TAKEN';
      if (skuTaken) { setProductCreateProposal(null); onRefresh?.(); }
      setError(skuTaken ? t('brainProductConflict') : t('brainProductSaveFailed'));
    } finally { setSavingProductCreateProposal(false); }
  };

  const saveProductUpdateProposal = async () => {
    if (!canManageCatalog || !productUpdateProposal || savingProductUpdateProposal) return;
    setSavingProductUpdateProposal(true); setError(''); setProposalNotice('');
    try {
      await patch(`/products/${encodeURIComponent(productUpdateProposal.productId)}`, {
        version: productUpdateProposal.expectedVersion,
        ...productUpdateProposal.changes,
      });
      setProductUpdateProposal(null);
      setProposalNotice(t('brainProductUpdateSaved'));
      onRefresh?.();
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && ['CATALOG_VERSION_CONFLICT', 'PRODUCT_NOT_FOUND'].includes(issue.code ?? '');
      if (staleProposal) { setProductUpdateProposal(null); onRefresh?.(); }
      setError(staleProposal ? t('brainProductUpdateConflict') : t('brainProductUpdateSaveFailed'));
    } finally { setSavingProductUpdateProposal(false); }
  };

  const saveUserCreateProposal = async () => {
    if (!isAdmin || !userCreateProposal || savingUserCreateProposal) return;
    if (userCreatePassword.length < 12 || userCreatePassword.length > 128) { setError(t('brainUserPasswordRequired')); return; }
    if (userCreatePassword !== userCreatePasswordConfirmation) { setError(t('passwordsDoNotMatch')); return; }
    if (userCreateProposal.role === 'admin' && !confirmAdminUserCreation) return;
    setSavingUserCreateProposal(true); setError(''); setProposalNotice('');
    try {
      await post('/users', {
        username: userCreateProposal.username,
        displayName: userCreateProposal.displayName,
        password: userCreatePassword,
        role: userCreateProposal.role,
        warehouseGrants: userCreateProposal.warehouseGrants.map(({ warehouseId, accessLevel }) => ({ warehouseId, accessLevel })),
      });
      setUserCreateProposal(null);
      setUserCreatePassword('');
      setUserCreatePasswordConfirmation('');
      setConfirmAdminUserCreation(false);
      setProposalNotice(t('brainUserSaved'));
      onRefresh?.();
    } catch (issue) {
      const usernameTaken = issue instanceof ApiError && issue.code === 'USERNAME_TAKEN';
      setError(usernameTaken ? t('brainUserConflict') : t('brainUserSaveFailed'));
    } finally { setSavingUserCreateProposal(false); }
  };

  const saveOrderCreateProposal = async () => {
    if (!orderCreateProposal || !orderCreateRequestKey || savingOrderCreateProposal) return;
    setSavingOrderCreateProposal(true); setError(''); setProposalNotice('');
    try {
      const result = await postWithIdempotency<OrderCreationResult>('/orders', {
        customerId: orderCreateProposal.customerId,
        customerName: orderCreateProposal.customerName,
        warehouseId: orderCreateProposal.warehouseId,
        lines: orderCreateProposal.lines.map(({ sku, quantity }) => ({ sku, quantity })),
        allowBackorder: false,
      }, orderCreateRequestKey);
      setOrderCreateProposal(null);
      setOrderCreateRequestKey('');
      setProposalNotice(`${t('brainOrderSaved')} ${result.orderNumber} · ${t(result.status === 'backordered' ? 'brainOrderBackordered' : 'brainOrderReserved')}`);
      onRefresh?.();
    } catch (issue) {
      const staleCustomer = issue instanceof ApiError && ['CUSTOMER_CHANGED', 'CUSTOMER_NOT_FOUND', 'CUSTOMER_INACTIVE'].includes(issue.code ?? '');
      const insufficientStock = issue instanceof ApiError && issue.code === 'INSUFFICIENT_AVAILABLE_STOCK';
      if (staleCustomer) { setOrderCreateProposal(null); setOrderCreateRequestKey(''); }
      setError(staleCustomer ? t('brainOrderCustomerChanged') : insufficientStock ? t('brainOrderStockChanged') : t('brainOrderSaveFailed'));
      onRefresh?.();
    } finally { setSavingOrderCreateProposal(false); }
  };

  const saveOrderCancelProposal = async () => {
    if (!orderCancelProposal || !orderCancelRequestKey || savingOrderCancelProposal) return;
    setSavingOrderCancelProposal(true); setError(''); setProposalNotice('');
    try {
      const result = await postWithIdempotency<OrderCancellationResult>(
        `/orders/${encodeURIComponent(orderCancelProposal.orderId)}/cancel`, {}, orderCancelRequestKey,
      );
      setOrderCancelProposal(null);
      setOrderCancelRequestKey('');
      setProposalNotice(`${t('brainOrderCancelSaved')} ${result.orderNumber} · ${result.releasedReservationCount} ${t('brainOrderCancelReservationsReleased')}`);
      onRefresh?.();
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && ['ORDER_NOT_FOUND', 'ORDER_NOT_CANCELLABLE', 'ORDER_HAS_SHIPPED_STOCK', 'ORDER_HAS_PICKED_STOCK', 'WAREHOUSE_ACCESS_DENIED'].includes(issue.code ?? '');
      if (staleProposal) { setOrderCancelProposal(null); setOrderCancelRequestKey(''); }
      setError(staleProposal ? t('brainOrderCancelConflict') : t('brainOrderCancelSaveFailed'));
      onRefresh?.();
    } finally { setSavingOrderCancelProposal(false); }
  };

  const savePurchaseOrderCreateProposal = async () => {
    if (!purchaseOrderCreateProposal || !purchaseOrderCreateRequestKey || savingPurchaseOrderCreateProposal) return;
    setSavingPurchaseOrderCreateProposal(true); setError(''); setProposalNotice('');
    try {
      const result = await postWithIdempotency<PurchaseOrderCreationResult>('/purchase-orders', {
        supplierId: purchaseOrderCreateProposal.supplierId,
        warehouseId: purchaseOrderCreateProposal.warehouseId,
        ...(purchaseOrderCreateProposal.expectedDate ? { expectedDate: purchaseOrderCreateProposal.expectedDate } : {}),
        lines: purchaseOrderCreateProposal.lines.map(({ sku, quantity }) => ({ sku, quantity })),
      }, purchaseOrderCreateRequestKey);
      setPurchaseOrderCreateProposal(null);
      setPurchaseOrderCreateRequestKey('');
      setProposalNotice(`${t('brainPurchaseOrderSaved')} ${result.orderNumber}`);
      onRefresh?.();
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && ['SUPPLIER_NOT_FOUND', 'PRODUCT_NOT_FOUND', 'WAREHOUSE_NOT_FOUND', 'WAREHOUSE_RECEIVING_LOCATION_REQUIRED', 'WAREHOUSE_ACCESS_DENIED'].includes(issue.code ?? '');
      if (staleProposal) { setPurchaseOrderCreateProposal(null); setPurchaseOrderCreateRequestKey(''); }
      setError(staleProposal ? t('brainPurchaseOrderConflict') : t('brainPurchaseOrderSaveFailed'));
      onRefresh?.();
    } finally { setSavingPurchaseOrderCreateProposal(false); }
  };

  const savePurchaseOrderCancelProposal = async () => {
    if (!purchaseOrderCancelProposal || !purchaseOrderCancelRequestKey || savingPurchaseOrderCancelProposal) return;
    setSavingPurchaseOrderCancelProposal(true); setError(''); setProposalNotice('');
    try {
      const result = await postWithIdempotency<PurchaseOrderCancellationResult>(
        `/purchase-orders/${encodeURIComponent(purchaseOrderCancelProposal.purchaseOrderId)}/cancel`,
        { expectedVersion: purchaseOrderCancelProposal.expectedVersion }, purchaseOrderCancelRequestKey,
      );
      setPurchaseOrderCancelProposal(null);
      setPurchaseOrderCancelRequestKey('');
      setProposalNotice(`${t('brainPurchaseOrderCancelSaved')} ${result.orderNumber}`);
      onRefresh?.();
    } catch (issue) {
      const staleProposal = issue instanceof ApiError && [
        'PURCHASE_ORDER_NOT_FOUND', 'PURCHASE_ORDER_CANCELLED', 'PURCHASE_ORDER_RECEIVED',
        'PURCHASE_ORDER_STATE_CHANGED', 'PURCHASE_ORDER_VERSION_CONFLICT', 'WAREHOUSE_ACCESS_DENIED',
      ].includes(issue.code ?? '');
      if (staleProposal) { setPurchaseOrderCancelProposal(null); setPurchaseOrderCancelRequestKey(''); }
      setError(staleProposal ? t('brainPurchaseOrderCancelConflict') : t('brainPurchaseOrderCancelSaveFailed'));
      onRefresh?.();
    } finally { setSavingPurchaseOrderCancelProposal(false); }
  };

  const userRoleLabels: Record<AuthUserRole, MessageKey> = {
    admin: 'brainUserRoleAdmin', warehouse_manager: 'brainUserRoleWarehouseManager',
    operator: 'brainUserRoleOperator', viewer: 'brainUserRoleViewer',
  };

  return <>
    <PageHeading eyebrow="SQUIRREL BRAIN" title={t('assistantTitle')} subtitle={t('assistantSubtitle')} />
    <section className="panel assistant-panel">
      <div className="assistant-status-row">
        <span className={`assistant-status-dot ${status?.status === 'ready' ? 'ready' : ''}`} />
        <strong>{status?.status === 'ready' ? [status.profile,status.providerId,status.model].filter(Boolean).join(' · ') : t('brainUnavailable')}</strong>
        {status?.remote && <span className="assistant-remote-badge">{t('brainRemote')}</span>}
      </div>
      {status?.remote && <div className="assistant-privacy-note">{t('brainRemoteNotice')}</div>}
      {status?.remote && status.destination && <BrainQuotas key={status.destination} destination={status.destination} admin={isAdmin} de={locale==='de'} busy={loading}/>}
      {status?.remote && !!status.historyDays && <div className="history-notice" role="note">{locale==='de'
        ? 'Externe Anfragen und Antworten werden verschlüsselt gespeichert und sind für Administratoren sichtbar. Aufbewahrung in Tagen: '+status.historyDays+'. Bitte keine vertraulichen Daten eingeben.'
        : 'External prompts and answers are stored encrypted and visible to administrators. Retention in days: '+status.historyDays+'. Avoid confidential information.'}</div>}
      {isAdmin && !!brainConfiguration?.historyDays && <BrainHistory locale={locale}/>}
      {isAdmin && <details className="assistant-provider-options">
        <summary>{t('brainProviderSettingsTitle')}</summary>
      {status?.status === 'ready' && <section className="assistant-provider-check" aria-labelledby="assistant-provider-check-title" aria-busy={checkingBrain}>
        <div className="assistant-provider-check-copy"><strong id="assistant-provider-check-title">{t('brainCheckTitle')}</strong><p>{t('brainCheckHint')}</p></div>
        {status.remote && <label className="assistant-remote-confirm">
          <input type="checkbox" checked={confirmRemoteTest} disabled={checkingBrain} onChange={(event) => { setConfirmRemoteTest(event.target.checked); setBrainCheck(null); setBrainCheckError(''); }} />
          <span>{t('brainCheckRemoteConsent')}</span>
        </label>}
        <button className="button button-secondary" type="button" onClick={() => void checkBrainProvider()} disabled={savingProvider || checkingBrain || (status.remote && !confirmRemoteTest)}>
          {checkingBrain ? t('brainCheckRunning') : t('brainCheckAction')}
        </button>
        {checkingBrain && <span className="sr-only" role="status" aria-live="polite">{t('brainCheckRunning')}</span>}
        {brainCheck && <div className={`assistant-provider-check-result ${brainCheck.status === 'ready' && brainCheck.connected && brainCheck.toolCalling ? 'success' : 'failure'}`} role="status" aria-live="polite">
          <strong>{brainCheck.status === 'not_configured' ? t('brainCheckNotConfigured') : brainCheck.status === 'ready' && brainCheck.connected && brainCheck.toolCalling ? t('brainCheckPassed') : t('brainCheckFailed')}</strong>
          <ul>
            <li>{t('brainCheckConnection')}: {brainCheck.connected ? t('brainCheckYes') : t('brainCheckNo')}</li>
            <li>{t('brainCheckToolCalling')}: {brainCheck.toolCalling ? t('brainCheckYes') : t('brainCheckNo')}</li>
          </ul>
          {Number.isFinite(brainCheck.durationMs) && brainCheck.durationMs >= 0 && <small>{t('brainCheckLatency')}: {brainCheck.durationMs.toLocaleString(locale === 'de' ? 'de-DE' : 'en-US')} ms</small>}
        </div>}
        {brainCheckError && <div className="assistant-provider-check-result failure" role="alert">{brainCheckError}</div>}
      </section>}
      <section className="assistant-provider-settings" aria-labelledby="assistant-provider-settings-title" aria-busy={savingProvider || loading}>
        <div className="assistant-provider-check-copy"><strong id="assistant-provider-settings-title">{t('brainProviderSettingsTitle')}</strong><p>{t('brainProviderSettingsHint')}</p></div>
        <div className="assistant-provider-settings-current"><span>{t('brainProviderSource')}: <strong>{brainConfiguration?.source === 'tenant' ? t('brainProviderSourceLocal') : t('brainProviderSourceEnvironment')}</strong></span>
          {brainConfiguration?.environment.remote && <span className="assistant-remote-badge">{t('brainProviderEnvironmentRemote')}</span>}</div>
        {brainConfiguration?.active.destination && !brainConfiguration.active.remote && <p role="alert">
          {locale==='de'?'Das gewählte externe Profil ist nicht mehr verfügbar. Bitte erneut auswählen.':'The external profile is no longer available. Choose a provider again.'}</p>}
        {!!brainConfiguration?.remoteChoices?.length && <fieldset className="brain-remote-options" disabled={savingProvider||checkingBrain||loading}>
          <legend>{locale==='de'?'Externe Modelle':'External models'}</legend>
          <label>{locale==='de'?'Anbieter und Modell':'Provider and model'}
            <select value={choice?.destination??''} onChange={e=>{setDestination(e.target.value);setRemoteConsent(false);}}>
              <option value="">—</option>
              {brainConfiguration.remoteChoices.map(c=><option key={c.destination} value={c.destination}>{c.profile} · {c.providerKind} · {c.model}</option>)}
            </select>
          </label>
          {choice&&<p>{choice.origin} · {choice.model}</p>}
          {choice && choice.destination!==brainConfiguration.active.destination && <>
            <label className="assistant-remote-confirm"><input type="checkbox" checked={remoteConsent} onChange={e=>setRemoteConsent(e.target.checked)}/>
              <span>{locale==='de'?'Ich erlaube die externe Verarbeitung von Anfragen, Gesprächsverlauf und Werkzeugergebnissen für diesen Arbeitsbereich. Kosten können entstehen.':'I allow external processing of prompts, conversation history and tool results for this workspace. Charges may apply.'}</span>
            </label>
            <button type="button" className="button button-secondary" disabled={!remoteConsent} onClick={saveRemoteProvider}>
              {locale==='de'?'Externes Modell aktivieren':'Activate external model'}</button>
          </>}
        </fieldset>}
        <strong>{locale==='de'?'Lokales Modell':'Local model'}</strong>
        <div className="assistant-provider-settings-fields">
          <label>{t('brainProviderKind')}<select value={providerKind} disabled={savingProvider || loading} onChange={(event) => setProviderKind(event.target.value as BrainProviderKind)}>
            <option value="ollama">Ollama</option><option value="openai-compatible">OpenAI-compatible</option>
          </select></label>
          <label>{t('brainProviderEndpoint')}<input type="url" maxLength={500} value={providerBaseUrl} disabled={savingProvider || loading} onChange={(event) => setProviderBaseUrl(event.target.value)} placeholder="http://127.0.0.1:11434" /></label>
          <label>{t('brainProviderModel')}<input type="text" maxLength={200} value={providerModel} disabled={savingProvider || loading} onChange={(event) => setProviderModel(event.target.value)} placeholder="qwen3" /></label>
        </div>
        <p className="assistant-provider-settings-note">{t('brainProviderSettingsPrivacy')}</p>
        {brainConfiguration?.source === 'tenant' && brainConfiguration.environment.remote && <label className="assistant-remote-confirm">
          <input type="checkbox" checked={confirmRemoteReset} disabled={savingProvider || loading} onChange={(event) => setConfirmRemoteReset(event.target.checked)} />
          <span>{t('brainProviderRemoteResetConsent')}</span>
        </label>}
        <div className="assistant-provider-settings-actions">
          <button className="button button-primary" type="button" onClick={() => void saveLocalProvider()} disabled={savingProvider || loading || !providerBaseUrl.trim() || !providerModel.trim()}>{savingProvider ? t('brainProviderSaving') : t('brainProviderSave')}</button>
          {brainConfiguration?.source === 'tenant' && <button className="button button-secondary" type="button" onClick={() => void resetProviderToEnvironment()} disabled={savingProvider || loading || (brainConfiguration.environment.remote && !confirmRemoteReset)}>{t('brainProviderResetAction')}</button>}
        </div>
        {providerSettingsNotice && <div className="assistant-provider-check-result success" role="status">{providerSettingsNotice}</div>}
        {providerSettingsError && <div className="assistant-provider-check-result failure" role="alert">{providerSettingsError}</div>}
      </section>
      </details>}
      {status && status.status !== 'ready' && <div className="assistant-setup-note"><strong>{t(status.status === 'misconfigured' ? 'brainNeedsFix' : 'brainNotConfigured')}</strong><p>{t('brainSetupInstructions')}</p><code>SQUIRREL_AI_BASE_URL · SQUIRREL_AI_MODEL</code><small>{t('brainLocalEndpointHelp')}</small></div>}
      <div className="assistant-transcript" aria-live="polite">
        {messages.length === 0 && <div className="assistant-empty"><span className="assistant-mark">S</span><strong>{t('assistantWelcome')}</strong><p>{t('assistantWelcomeHint')}</p></div>}
        {messages.map((item) => <article key={item.id} className={`assistant-message ${item.role}`}><div className="assistant-message-label">{item.role === 'user' ? t('assistantYou') : 'Squirrel'}</div><p>{item.content}</p>{item.tools && item.tools.length > 0 && <small>{t('assistantReadTools')}: {item.tools.join(', ')}</small>}</article>)}
        {isAdmin && proposal && <div className="assistant-setup-note"><strong>{t('brainLayoutProposal')}</strong><p>{t('brainLayoutProposalHint')}</p>
          {proposal.layout.widgets.length > 0 ? <ul>{proposal.layout.widgets.map((widget) => {
            const module = modules.find((item) => item.moduleId === widget.moduleId);
            const moduleName = module?.name[locale] || module?.name.en || widget.moduleId;
            return <li key={widget.instanceId}>{moduleName} · {t('brainLayoutWidgetSize')}: {widget.width} × {widget.height} · {t('brainLayoutPosition')}: {widget.x}, {widget.y}</li>;
          })}</ul> : <p>{t('brainLayoutNoWidgets')}</p>}
          <button className="button button-primary" type="button" onClick={() => void saveProposal()} disabled={savingProposal}>{savingProposal ? t('layoutSaving') : t('brainLayoutSave')}</button></div>}
        {isAdmin && workflowProposal && <div className="assistant-setup-note"><strong>{t('brainWorkflowProposal')}</strong><p>{t('brainWorkflowProposalHint')}</p>
          <p><strong>{t('workflowName')}:</strong> {workflowProposal.definition.name} · <strong>{t('workflowTrigger')}:</strong> {summarizeWorkflowTrigger(workflowProposal.definition.trigger, t)}</p>
          <ul>{workflowProposal.definition.steps.map((step) => <li key={step.id}><strong>{step.kind === 'condition' ? t('workflowCondition') : step.kind === 'approval' ? t('workflowApproval') : step.kind === 'brain_rewrite' ? t('flowBrain') : step.kind === 'email_send' ? t('flowSend') : step.kind === 'email_draft' ? t('flowDraft') : t('workflowNotification')}:</strong> {summarizeWorkflowStep(step, t)}</li>)}</ul>
          <p>{t('brainWorkflowInactiveHint')}</p>
          <button className="button button-primary" type="button" onClick={() => void saveWorkflowProposal()} disabled={savingWorkflowProposal}>{savingWorkflowProposal ? t('layoutSaving') : t('brainWorkflowSave')}</button></div>}
        {canManageCatalog && handlingProposal && <div className="assistant-setup-note assistant-handling-proposal">
          <strong><bdi>{handlingProposal.sku}</bdi> · {handlingProposal.productName}</strong>
          <p>{handlingProposal.lotId ? <>{locale==='de'?'Charge':'Lot'} <bdi>{handlingProposal.lotCode}</bdi></> : locale==='de'?'Gesamter Artikel':'Entire product'}</p>
          <dl>{(['current','markers'] as const).map(key=><div key={key}>
            <dt>{key==='current'?(locale==='de'?'Bisher':'Before'):(locale==='de'?'Nach dem Speichern':'After saving')}</dt>
            <dd>{handlingProposal[key].length?<Markers markers={handlingProposal[key]} locale={locale}/>:locale==='de'?'Keine':'None'}</dd>
          </div>)}</dl>
          <div className="assistant-proposal-actions">
            <button type="button" className="button button-primary" disabled={savingHandling} onClick={()=>void saveHandling()}>{locale==='de'?'Kennzeichnungen speichern':'Save markers'}</button>
            <button type="button" className="text-button" disabled={savingHandling} onClick={()=>setHandlingProposal(null)}>{locale==='de'?'Verwerfen':'Discard'}</button>
          </div>
        </div>}
        {canManageCatalog && internalBarcodeProposal && <div className="assistant-setup-note assistant-barcode-proposal"><strong>{t('brainBarcodeProposal')}</strong><p>{t('brainBarcodeProposalHint')}</p>
          <p><strong>{internalBarcodeProposal.sku}</strong> · {internalBarcodeProposal.productName}</p>
          <div className="internal-barcode-preview"><InternalBarcodeSvg value={internalBarcodeProposal.internalBarcode} label={t('internalBarcode')} /><code>{internalBarcodeProposal.internalBarcode}</code><button className="button button-secondary small-button" type="button" onClick={() => downloadInternalBarcodeSvg(internalBarcodeProposal.internalBarcode)}>{t('downloadInternalLabel')}</button></div>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveInternalBarcodeProposal()} disabled={savingInternalBarcode}>{savingInternalBarcode ? t('layoutSaving') : t('brainBarcodeSave')}</button>
            <button className="text-button" type="button" onClick={() => setInternalBarcodeProposal(null)} disabled={savingInternalBarcode}>{t('workflowRemove')}</button></div></div>}
        {canManageCatalog && productCreateProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainProductProposal')}</strong><p>{t('brainProductProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('sku')}</dt><dd>{productCreateProposal.sku}</dd></div>
            <div><dt>{t('productName')}</dt><dd>{productCreateProposal.name}</dd></div>
            <div><dt>{t('category')}</dt><dd>{productCreateProposal.category}</dd></div>
            <div><dt>{t('unit')}</dt><dd>{productCreateProposal.uom}</dd></div>
            <div><dt>{t('reorderPoint')}</dt><dd>{productCreateProposal.reorderPoint}</dd></div>
            <div><dt>{t('safetyStock')}</dt><dd>{productCreateProposal.safetyStock}</dd></div>
            {productCreateProposal.maxStock !== undefined && <div><dt>{t('maxStock')}</dt><dd>{productCreateProposal.maxStock}</dd></div>}
            <div><dt>{t('trackingMode')}</dt><dd>{t(productCreateProposal.trackingMode === 'serial' ? 'trackingSerial' : productCreateProposal.trackingMode === 'none' ? 'trackingNone' : 'trackingLot')}</dd></div>
            <div><dt>{t('rotationPolicy')}</dt><dd>{t(productCreateProposal.rotationPolicy === 'fefo' ? 'rotationFEFO' : productCreateProposal.rotationPolicy === 'fifo' ? 'rotationFIFO' : 'rotationLIFO')}</dd></div>
            {productCreateProposal.tags && <div><dt>{t('productTags')}</dt><dd>{productCreateProposal.tags.join(', ') || '—'}</dd></div>}
          </dl>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveProductCreateProposal()} disabled={savingProductCreateProposal}>{savingProductCreateProposal ? t('layoutSaving') : t('brainProductSave')}</button>
            <button className="text-button" type="button" onClick={() => setProductCreateProposal(null)} disabled={savingProductCreateProposal}>{t('workflowRemove')}</button></div></div>}
        {canManageCatalog && productUpdateProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainProductUpdateProposal')}</strong><p>{t('brainProductUpdateHint')}</p>
          <p><strong>{t('sku')}:</strong> {productUpdateProposal.sku}</p>
          <dl className="assistant-product-fields">
            {productUpdateProposal.changes.name !== undefined && <div><dt>{t('productName')}</dt><dd>{productUpdateProposal.current.name} → {productUpdateProposal.changes.name}</dd></div>}
            {productUpdateProposal.changes.category !== undefined && <div><dt>{t('category')}</dt><dd>{productUpdateProposal.current.category} → {productUpdateProposal.changes.category}</dd></div>}
            {productUpdateProposal.changes.tags !== undefined && <div><dt>{t('productTags')}</dt><dd>{productUpdateProposal.current.tags?.join(', ') || '—'} → {productUpdateProposal.changes.tags.join(', ') || '—'}</dd></div>}
            {productUpdateProposal.changes.reorderPoint !== undefined && <div><dt>{t('reorderPoint')}</dt><dd>{productUpdateProposal.current.reorderPoint} → {productUpdateProposal.changes.reorderPoint}</dd></div>}
            {productUpdateProposal.changes.safetyStock !== undefined && <div><dt>{t('safetyStock')}</dt><dd>{productUpdateProposal.current.safetyStock} → {productUpdateProposal.changes.safetyStock}</dd></div>}
            {Object.hasOwn(productUpdateProposal.changes, 'maxStock') && <div><dt>{t('maxStock')}</dt><dd>{productUpdateProposal.current.maxStock ?? '—'} → {productUpdateProposal.changes.maxStock ?? '—'}</dd></div>}
            {productUpdateProposal.changes.rotationPolicy !== undefined && <div><dt>{t('rotationPolicy')}</dt><dd>{t(productUpdateProposal.current.rotationPolicy === 'fefo' ? 'rotationFEFO' : productUpdateProposal.current.rotationPolicy === 'fifo' ? 'rotationFIFO' : 'rotationLIFO')} → {t(productUpdateProposal.changes.rotationPolicy === 'fefo' ? 'rotationFEFO' : productUpdateProposal.changes.rotationPolicy === 'fifo' ? 'rotationFIFO' : 'rotationLIFO')}</dd></div>}
          </dl>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveProductUpdateProposal()} disabled={savingProductUpdateProposal}>{savingProductUpdateProposal ? t('layoutSaving') : t('brainProductUpdateSave')}</button>
            <button className="text-button" type="button" onClick={() => setProductUpdateProposal(null)} disabled={savingProductUpdateProposal}>{t('workflowRemove')}</button></div></div>}
        {isAdmin && userCreateProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainUserProposal')}</strong><p>{t('brainUserProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('username')}</dt><dd>{userCreateProposal.username}</dd></div>
            <div><dt>{t('displayName')}</dt><dd>{userCreateProposal.displayName}</dd></div>
            <div><dt>{t('role')}</dt><dd>{t(userRoleLabels[userCreateProposal.role])}</dd></div>
            <div><dt>{t('warehouseAccess')}</dt><dd>{userCreateProposal.role === 'admin'
              ? t('adminAlreadyHasAccess')
              : userCreateProposal.warehouseGrants.length > 0
                ? userCreateProposal.warehouseGrants.map((grant) => `${grant.warehouseCode} · ${grant.warehouseName} · ${t(grant.accessLevel === 'edit' ? 'editAccess' : 'viewAccess')}`).join(', ')
                : t('noAccess')}</dd></div>
          </dl>
          {userCreateProposal.role === 'admin' && <p className="inline-note" role="note">{t('brainUserAdminWarning')}</p>}
          <label>{t('brainUserInitialPassword')}<input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={userCreatePassword} onChange={(event) => setUserCreatePassword(event.target.value)} /></label>
          <label>{t('brainUserRepeatPassword')}<input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={userCreatePasswordConfirmation} onChange={(event) => setUserCreatePasswordConfirmation(event.target.value)} /></label>
          {userCreateProposal.role === 'admin' && <label className="assistant-remote-confirm"><input type="checkbox" checked={confirmAdminUserCreation} disabled={savingUserCreateProposal} onChange={(event) => setConfirmAdminUserCreation(event.target.checked)} /><span>{t('brainUserAdminConfirm')}</span></label>}
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveUserCreateProposal()} disabled={savingUserCreateProposal || (userCreateProposal.role === 'admin' && !confirmAdminUserCreation)}>{savingUserCreateProposal ? t('layoutSaving') : t('brainUserSave')}</button>
            <button className="text-button" type="button" onClick={() => { setUserCreateProposal(null); setUserCreatePassword(''); setUserCreatePasswordConfirmation(''); setConfirmAdminUserCreation(false); }} disabled={savingUserCreateProposal}>{t('workflowRemove')}</button></div></div>}
        {orderCreateProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainOrderProposal')}</strong><p>{t('brainOrderProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('customer')}</dt><dd>{orderCreateProposal.customerName}</dd></div>
            <div><dt>{t('warehouse')}</dt><dd>{orderCreateProposal.warehouseCode} · {orderCreateProposal.warehouseName}</dd></div>
          </dl>
          <ul>{orderCreateProposal.lines.map((line) => <li key={line.sku}><strong>{line.sku}</strong> · {line.productName} · {line.quantity} {line.uom}</li>)}</ul>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveOrderCreateProposal()} disabled={savingOrderCreateProposal}>{savingOrderCreateProposal ? t('layoutSaving') : t('brainOrderSave')}</button>
            <button className="text-button" type="button" onClick={() => { setOrderCreateProposal(null); setOrderCreateRequestKey(''); }} disabled={savingOrderCreateProposal}>{t('workflowRemove')}</button></div></div>}
        {orderCancelProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainOrderCancelProposal')}</strong><p>{t('brainOrderCancelProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('orderNumber')}</dt><dd>{orderCancelProposal.orderNumber}</dd></div>
            <div><dt>{t('customer')}</dt><dd>{orderCancelProposal.customerName}</dd></div>
            <div><dt>{t('warehouse')}</dt><dd>{orderCancelProposal.warehouseCode} · {orderCancelProposal.warehouseName}</dd></div>
          </dl>
          <ul>{orderCancelProposal.lines.map((line) => <li key={line.sku}><strong>{line.sku}</strong> · {line.productName} · {line.ordered} {line.uom} · {t('brainOrderCancelReserved')}: {line.reserved}</li>)}</ul>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void saveOrderCancelProposal()} disabled={savingOrderCancelProposal}>{savingOrderCancelProposal ? t('layoutSaving') : t('brainOrderCancelSave')}</button>
            <button className="text-button" type="button" onClick={() => { setOrderCancelProposal(null); setOrderCancelRequestKey(''); }} disabled={savingOrderCancelProposal}>{t('workflowRemove')}</button></div></div>}
        {purchaseOrderCreateProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainPurchaseOrderProposal')}</strong><p>{t('brainPurchaseOrderProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('supplierName')}</dt><dd>{purchaseOrderCreateProposal.supplierName}</dd></div>
            <div><dt>{t('warehouse')}</dt><dd>{purchaseOrderCreateProposal.warehouseCode} · {purchaseOrderCreateProposal.warehouseName}</dd></div>
            <div><dt>{t('expectedDate')}</dt><dd>{purchaseOrderCreateProposal.expectedDate ?? '—'}</dd></div>
          </dl>
          <ul>{purchaseOrderCreateProposal.lines.map((line) => <li key={line.sku}><strong>{line.sku}</strong> · {line.productName} · {line.quantity} {line.uom}</li>)}</ul>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void savePurchaseOrderCreateProposal()} disabled={savingPurchaseOrderCreateProposal}>{savingPurchaseOrderCreateProposal ? t('layoutSaving') : t('brainPurchaseOrderSave')}</button>
            <button className="text-button" type="button" onClick={() => { setPurchaseOrderCreateProposal(null); setPurchaseOrderCreateRequestKey(''); }} disabled={savingPurchaseOrderCreateProposal}>{t('workflowRemove')}</button></div></div>}
        {purchaseOrderCancelProposal && <div className="assistant-setup-note assistant-product-proposal"><strong>{t('brainPurchaseOrderCancelProposal')}</strong><p>{t('brainPurchaseOrderCancelProposalHint')}</p>
          <dl className="assistant-product-fields">
            <div><dt>{t('orderNumber')}</dt><dd>{purchaseOrderCancelProposal.orderNumber}</dd></div>
            <div><dt>{t('supplierName')}</dt><dd>{purchaseOrderCancelProposal.supplierName}</dd></div>
            <div><dt>{t('warehouse')}</dt><dd>{purchaseOrderCancelProposal.warehouseCode} · {purchaseOrderCancelProposal.warehouseName}</dd></div>
            <div><dt>{t('status')}</dt><dd>{purchaseOrderCancelProposal.status === 'open' ? t('purchaseOrderOpen') : t('purchaseOrderPartial')}</dd></div>
          </dl>
          <ul>{purchaseOrderCancelProposal.lines.map((line) => <li key={line.sku}><strong>{line.sku}</strong> · {line.productName} · {t('orderedQuantity')}: {line.ordered} {line.uom} · {t('receivedQuantity')}: {line.received} · {t('outstandingQuantity')}: {line.outstanding}</li>)}</ul>
          <div className="assistant-proposal-actions"><button className="button button-primary" type="button" onClick={() => void savePurchaseOrderCancelProposal()} disabled={savingPurchaseOrderCancelProposal}>{savingPurchaseOrderCancelProposal ? t('layoutSaving') : t('brainPurchaseOrderCancelSave')}</button>
            <button className="text-button" type="button" onClick={() => { setPurchaseOrderCancelProposal(null); setPurchaseOrderCancelRequestKey(''); }} disabled={savingPurchaseOrderCancelProposal}>{t('workflowRemove')}</button></div></div>}
        {loading && <div className="assistant-thinking"><span className="spinner" />{t('assistantThinking')}</div>}
      </div>
      {error && <div role="alert" className="assistant-error">{error}</div>}
      {proposalNotice && <div role="status" className="assistant-privacy-note">{proposalNotice}</div>}
      <p className="assistant-scope-note assistant-routing" role="status" data-local={localOnly}>
        {t(localOnly ? 'localRequestHint' : 'localSalesHint')}
      </p>
      {status?.remote&&messages.length>0&&<button type="button" className="text-button" disabled={loading}
        onClick={()=>{setMessages([]);setError('');}}>{locale==='de'?'Neuer Chat ohne bisherigen Verlauf':'Start a new chat without history'}</button>}
      <form className="assistant-composer" onSubmit={(event) => void submit(event)}>
        <label className="sr-only" htmlFor="assistant-message">{t('assistantPrompt')}</label>
        <textarea id="assistant-message" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder={t('assistantPrompt')} maxLength={1000} disabled={loading} />
        <button className="button button-primary" type="submit" disabled={!canSend}>{loading ? t('assistantThinking') : t('assistantSend')}</button>
      </form>
      <p className="assistant-scope-note">{t('assistantReadOnlyNote')}</p>
    </section>
  </>;
}

