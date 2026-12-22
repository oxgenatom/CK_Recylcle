import { defineConfig } from "@playwright/test";
process.env.CK_TENANCY_E2E="true";
const port=process.env.CK_PORT||"3035";
export default defineConfig({
  testDir:"tests/e2e",testMatch:"tenancy.spec.ts",workers:1,timeout:90000,
  use:{baseURL:"http://127.0.0.1:"+port,actionTimeout:15000,trace:'retain-on-failure',screenshot:'only-on-failure',...(process.env.CK_BROWSER_CHANNEL==='msedge'?{channel:'msedge'}:{})},
  webServer:{command:"npm run dev:mock",env:{CK_E2E:"false",CK_TEST_PRODUCTION_SERVER:"true",CK_MULTI_TENANT_ENABLED:"true",CK_SELF_SIGNUP_ENABLED:"true",CK_SIGNUP_RATE_LIMIT:"100",CK_PORT:port,CK_TEST_DB_PORT:process.env.CK_TEST_DB_PORT||"54342"},url:"http://127.0.0.1:"+port,reuseExistingServer:false,timeout:120000},
  projects:[{name:"mobile",use:{viewport:{width:390,height:844}}},{name:"tablet",use:{viewport:{width:1024,height:768}}}],
});
