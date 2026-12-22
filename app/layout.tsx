import "./globals.css";
import CompanyScope from "@/components/CompanyScope";
import HomeNavigation from "@/components/HomeNavigation";
import { authenticatedIdentity,selectedCompany,HttpError } from "@/lib/auth";
import { TenantService } from "@/lib/tenancy";
import { multiTenantEnabled } from "@/lib/tenancy-config";
export const dynamic="force-dynamic";
export const metadata={title:"CK Recycle • รับสินค้า",description:"ระบบรับสินค้า CK Recycle"};
export default async function Layout({children}:{children:React.ReactNode}) {
  let authenticated=false,companyId:string|null=null;
  let choices:{id:string;name:string;tenant_name:string}[]=[];
  const enabled=multiTenantEnabled();
  if(enabled) {
    try {
      const identity=await authenticatedIdentity(true);authenticated=true;
      choices=await new TenantService().companies(identity.id);
      try {companyId=(await selectedCompany(identity.id)).id;} catch(e) {if(!(e instanceof HttpError&&e.status===403))throw e;}
    } catch(e) {if(!(e instanceof HttpError))console.error('Company shell unavailable');}
  }
  const serialized=JSON.stringify(companyId).replace(/</g,'\\u003c');
  const script=`(function(){const company=${serialized};if(!company)return;const original=window.fetch;window.fetch=function(input,init){const request=new Request(input,init);const url=new URL(request.url);if(url.origin===location.origin&&url.pathname.startsWith('/api/')&&!url.pathname.startsWith('/api/auth/')){const headers=new Headers(request.headers);if(!headers.has('x-ck-company'))headers.set('x-ck-company',company);return original.call(this,new Request(request,{headers}));}return original.call(this,request);};})();`;
  return <html lang="th"><head>
    {enabled&&companyId&&<script id="ck-company-scope" dangerouslySetInnerHTML={{__html:script}}/>}
  </head><body>
    <HomeNavigation />
    {enabled?<CompanyScope companyId={companyId} choices={choices} authenticated={authenticated}>{children}</CompanyScope>:children}
  </body></html>;
}
