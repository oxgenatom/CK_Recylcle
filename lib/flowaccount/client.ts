import "server-only";
import { createHash } from "node:crypto";
import { loadCompanyFlowEnvironment } from "../company-flow";
import { reserve } from "./budget";
import { catalogConfig, submissionConfig, PRODUCTION_BASE } from "./config";
import { CatalogTransport, CompanyInfoTransport, SandboxTransport } from "./transport";
import { companyHeader, mockCompanyInfo, type CompanyHeaderImport } from "./company-info";
import { localCatalogLoginAllowed } from "./access";
import { catalogErrorMessage } from "./errors";
import { HttpError } from "../http-error";
import {
  allPages,
  mapContacts,
  mapProducts,
  mockSuppliers,
  mockProducts,
  OutcomeUnknown,
  purchaseReadback,
} from "./core";
export function mode() {
  const value = process.env.FLOW_MODE;
  if (value && value !== "mock" && value !== "live")
    throw new Error("FLOW_MODE ต้องเป็น mock หรือ live");
  return value === "live" ? "live" : "mock";
}
const transports=new Map<string,CatalogTransport>();
let statusReader: { key: string; transport: SandboxTransport } | undefined;
let companyReader: { key: string; transport: CompanyInfoTransport } | undefined;
export async function fetchCompanyHeader(company: string): Promise<CompanyHeaderImport> {
  try {
    let raw: unknown;
    const currentMode = mode();
    if (currentMode === "mock") raw = mockCompanyInfo;
    else {
      const config = catalogConfig(await loadCompanyFlowEnvironment(company));
      const key = company + "\n" + config.baseUrl + "\n" + config.clientId + "\n" + config.clientSecret;
      if (!companyReader || companyReader.key !== key)
        companyReader = { key, transport: new CompanyInfoTransport({ ...config, beforeRequest: () => reserve(company) }) };
      raw = await companyReader.transport.get("/company/info");
    }
    return { ...companyHeader(raw), source: currentMode === "mock" ? "mock" : "flowaccount", fetchedAt: new Date().toISOString() };
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.name === "ZodError") {
      const issues = (error as unknown as { issues: { path: (string | number)[] }[] }).issues;
      throw Object.assign(new HttpError(502, "FlowAccount ส่งข้อมูลบริษัทไม่ครบหรือรูปแบบเปลี่ยน กรุณาตรวจข้อมูลบริษัทแล้วลองใหม่"), { invalidFields: issues.map(issue => issue.path.join(".")) });
    }
    const code = error instanceof Error ? error.message : "";
    if (/auth_|read_http_40[13]/.test(code))
      throw new HttpError(502, "FlowAccount ไม่อนุญาตอ่านข้อมูลบริษัท กรุณาตรวจบัญชีและสิทธิ์การเชื่อมต่อ");
    if (/read_http_429/.test(code))
      throw new HttpError(429, "FlowAccount จำกัดการเรียกข้อมูล กรุณารออย่างน้อย 1 นาทีแล้วลองใหม่");
    throw new HttpError(502, "ดึงข้อมูลบริษัทจาก FlowAccount ไม่สำเร็จ กรุณาตรวจการเชื่อมต่อหรือข้อมูลบริษัทแล้วลองใหม่");
  }
}
let nextRead = 0;
// Wait only before HTTP reads/auth and before claiming an attempt. Never repeat a purchase POST.
async function reserveReadSlot(company?:string) {
  for (;;) {
    try { return await reserve(company); }
    catch (e) {
      if (!(e instanceof HttpError && e.status === 429) || process.env.VERCEL) throw e;
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
  }
}
async function catalogBudget(company?:string) {
  if (!localCatalogLoginAllowed()) return reserveReadSlot(company);
  // Reserve slots synchronously, including concurrent refreshes. Local refresh can span minutes.
  const at = Math.max(Date.now(), nextRead);
  nextRead = at + 3500;
  await new Promise((resolve) =>
    setTimeout(resolve, Math.max(0, at - Date.now())),
  );
}
async function catalogTransport(company?:string,providedEnv?:Record<string,string|undefined>) {
  const env=providedEnv||await loadCompanyFlowEnvironment(company),config=catalogConfig(env);
  const cacheKey=createHash('sha256').update(JSON.stringify([company,config.baseUrl,config.clientId,config.clientSecret])).digest('hex');
  let transport=transports.get(cacheKey);
  if(!transport) { if(transports.size>=100) transports.clear(); transport=new CatalogTransport({...config,beforeRequest:()=>catalogBudget(company)}); transports.set(cacheKey,transport); }
  return transport;
}
export async function catalogPage(kind:"contacts"|"product-masters", page:number,company?:string,env?:Record<string,string|undefined>) {
  try { return await (await catalogTransport(company,env)).get(`/${kind}?currentPage=${page}&pageSize=100`); }
  catch(e) { if(e instanceof HttpError)throw e;throw new HttpError(503,catalogErrorMessage(e)); }
}
export async function token(company?:string) {
  return mode() === "mock" ? "mock" : (await catalogTransport(company)).token();
}
export async function catalog(company?:string) {
  if (mode() === "mock")
    return { suppliers: mockSuppliers, products: mockProducts };
  try {
    const s = await catalogTransport(company);
    return {
      suppliers: mapContacts(
        await allPages((p) =>
          s.get("/contacts?currentPage=" + p + "&pageSize=100"),
        ),
      ),
      products: mapProducts(
        await allPages((p) =>
          s.get("/product-masters?currentPage=" + p + "&pageSize=100"),
        ),
      ),
    };
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(503, catalogErrorMessage(e));
  }
}
export async function createPurchase(body: unknown, access: string,company?:string) {
  if (mode() === "live")
    return { kind: "synced" as const, ...await (await purchaseTransport(company)).purchase(body, access) };
  if (mode() === "mock") {
    if (process.env.MOCK_SCENARIO === "timeout")
      throw new OutcomeUnknown("mock_timeout");
    if (process.env.MOCK_SCENARIO === "reject")
      return { kind: "failed" as const, code: "mock_rejected" };
    return {
      kind: "synced" as const,
      id: "mock-" + crypto.randomUUID(),
      number: "MOCK-" + Date.now(),
    };
  }
  throw new Error("Phase 1: อ่านข้อมูลเท่านั้น");
}
export async function fetchPurchase(id: string,company?:string): Promise<{
  status: boolean;
  data: {
    externalDocumentId: string;
    grandTotal: number;
    documentId: number;
    documentSerial: string;
    contactId: number;
    publishedOn: string;
    status?: string | number;
  };
}> {
  const config = catalogConfig(await loadCompanyFlowEnvironment(company));
  const reader = new SandboxTransport({ ...config, receiptReadOnly: true, beforeRequest: ()=>reserveReadSlot(company) });
  return purchaseReadback(await reader.get("/purchases/" + id), id);
}
export async function fetchPurchaseStatus(id: string,company?:string) {
  const config = catalogConfig(await loadCompanyFlowEnvironment(company));
  const key = config.baseUrl + "\n" + config.clientId + "\n" + config.clientSecret;
  if (!statusReader || statusReader.key !== key)
    statusReader = { key, transport: new SandboxTransport({ ...config, receiptReadOnly: true, beforeRequest: ()=>reserveReadSlot(company) }) };
  return statusReader.transport.purchaseStatus(id);
}
async function purchaseTransport(company?:string) {
  const config = submissionConfig(await loadCompanyFlowEnvironment(company)); // Check every request even after transport has been cached.
  return new SandboxTransport({ ...config, productionPurchase: config.baseUrl === PRODUCTION_BASE, beforeRequest: ()=>reserveReadSlot(company) });
}
export async function preparePurchase(company?:string) {
  if (mode() === "live") {
    const access = await (await purchaseTransport(company)).token();
    await reserveReadSlot(company);
    return access;
  }
  const access = await token(company);
  return access;
}
