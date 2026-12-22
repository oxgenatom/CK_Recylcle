import { SANDBOX_BASE, PRODUCTION_BASE } from "./config";
import { OutcomeUnknown, documentResult } from "./core";
type Options = {
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  fetcher?: typeof fetch;
  beforeRequest?: () => Promise<void>;
  readOnly?: boolean;
  productionPurchase?: boolean;
  receiptReadOnly?: boolean;
  companyReadOnly?: boolean;
};
// No environment access or logging here; imported only by server integration and CLI/tests.
export class SandboxTransport {
  private cached?: { token: string; expires: number };
  private requesting?: Promise<string>;
  private fetcher: typeof fetch;
  constructor(private options: Options) {
    if (
      options.baseUrl !== SANDBOX_BASE &&
      !((options.readOnly || options.productionPurchase || options.receiptReadOnly || options.companyReadOnly) && options.baseUrl === PRODUCTION_BASE)
    )
      throw new Error("sandbox_only");
    this.fetcher = options.fetcher ?? fetch;
  }
  async token(): Promise<string> {
    if (this.cached && this.cached.expires > Date.now() + 60000)
      return this.cached.token;
    if (this.requesting) return this.requesting;
    this.requesting = this.requestToken();
    try {
      return await this.requesting;
    } finally {
      this.requesting = undefined;
    }
  }
  private async requestToken() {
    await this.options.beforeRequest?.();
    const r = await this.fetcher(this.options.baseUrl + "/token", {
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        scope: "flowaccount-api",
        client_id: this.options.clientId,
        client_secret: this.options.clientSecret,
      }),
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    });
    let data;
    try {
      data = await r.json();
    } catch {
      throw new Error("sandbox_auth_invalid_response");
    }
    if (
      !r.ok ||
      typeof data.access_token !== "string" ||
      !data.access_token ||
      !Number.isFinite(data.expires_in) ||
      data.expires_in <= 0 ||
      String(data.token_type).toLowerCase() !== "bearer"
    )
      throw new Error(["invalid_client", "invalid_scope", "unsupported_grant_type"].includes(data?.error) ? "sandbox_auth_failed_" + data.error : "sandbox_auth_failed");
    this.cached = {
      token: data.access_token,
      expires: Date.now() + data.expires_in * 1000,
    };
    return data.access_token as string;
  }
  async get(path: string): Promise<any> {
    return this.read(path, false);
  }
  async purchaseStatus(id: string): Promise<unknown> {
    if (!this.options.receiptReadOnly || !/^[1-9]\d*$/.test(id)) throw new Error("receipt_read_path_invalid");
    return this.read("/purchases/" + id, true);
  }
  private async read(path: string, allowDocumentNotFound: boolean): Promise<any> {
    if (this.options.companyReadOnly && path !== "/company/info") throw new Error("company_info_path_invalid");
    if (this.options.receiptReadOnly && !/^\/purchases\/[1-9]\d*$/.test(path)) throw new Error("receipt_read_path_invalid");
    if (
      this.options.readOnly &&
      !/^\/(contacts|product-masters)\?currentPage=\d+&pageSize=100$/.test(path)
    )
      throw new Error("catalog_path_invalid");
    if (!/^\/(contacts|product-masters|purchases)(\/\d+)?(\?.*)?$/.test(path) && !(this.options.companyReadOnly && path === "/company/info"))
      throw new Error("sandbox_path_invalid");
    const access = await this.token();
    await this.options.beforeRequest?.();
    const r = await this.fetcher(this.options.baseUrl + path, {
      redirect: "error",
      headers: { Authorization: "Bearer " + access },
      signal: AbortSignal.timeout(10000),
      cache: "no-store",
    });
    if (allowDocumentNotFound && [400, 404].includes(r.status)) {
      const data = await r.json();
      if (data?.status === false && Number(data.code) === 190000) return data;
    }
    if (!r.ok) throw new Error("sandbox_read_http_" + r.status);
    return r.json();
  }
  // Caller reserves the budget before claiming the database state. Exactly one POST, no retry.
  async purchase(body: unknown, access: string) {
    if (this.options.readOnly || this.options.receiptReadOnly || this.options.companyReadOnly) throw new Error("catalog_read_only");
    try {
      const r = await this.fetcher(this.options.baseUrl + "/purchases", {
        method: "POST",
        redirect: "error",
        headers: {
          Authorization: "Bearer " + access,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(20000),
      });
      if (!r.ok) throw new OutcomeUnknown("sandbox_http_" + r.status);
      return documentResult(await r.json());
    } catch (e) {
      throw e instanceof OutcomeUnknown
        ? e
        : new OutcomeUnknown("sandbox_transport_or_response_error");
    }
  }
}
export class CatalogTransport extends SandboxTransport {
  constructor(options: Omit<Options, "readOnly">) {
    super({ ...options, readOnly: true });
  }
}
export class CompanyInfoTransport extends SandboxTransport {
  constructor(options: Pick<Options, "baseUrl" | "clientId" | "clientSecret" | "fetcher" | "beforeRequest">) {
    super({ ...options, companyReadOnly: true });
  }
}
