# GitHub CI → Vercel production

Production is released from `oxgenatom/CK_Recylcle`, branch `feat/receiving-app`, through `.github/workflows/deploy-production.yml`. Push changes to that branch and monitor both **CI** and **Deploy production** in GitHub Actions. The live URL is https://ck-recycle.vercel.app.

## Release gate

`workflow_run` starts the deployment workflow only after CI completes. The deployment job requires a successful push run from this repository and branch, and independently checks all seven required jobs through the GitHub API: unit/migration/typecheck/build/production smoke plus six browser suites. Failed, skipped, cancelled, pull-request, fork and superseded runs cannot deploy. This is a separate workflow so CI cancellation cannot interrupt a promotion.

The privileged job installs no application dependencies and does not execute application code. It reads committed blobs from the tested SHA, uploads them to a staged Vercel production build without assigning live domains, waits for READY, and compares the source hashes. It then checks the latest branch SHA and active production deployment again before promotion. Deployment runs are serialized. A newer commit causes the older staged deployment to be skipped; a production change during the build causes a failure. GitHub's run summary and `production-deployment-proof` artifact record the exact SHA and deployment ID.

Before upload, the current production deployment must have `meta.validatedGitCommit`, be an ancestor of the new commit, and have all source files matching that commit. The one-time audited bootstrap compares runtime source because historical CI files and documentation differed. This prevents a local/manual release from being silently overwritten. An already-live commit is checked without rebuilding. After promotion the workflow checks public pages, protected API responses and receipt action CSS. It does not write business data, run database migrations or modify FlowAccount.

## Configured access

- GitHub environment `production` allows only branch `feat/receiving-app`.
- Repository variables: `VERCEL_ORG_ID`, `VERCEL_PROJECT_ID`, `VERCEL_OIDC_POLICY_ID`. These IDs are not credentials.
- The Vercel OIDC policy permits only this repository ID, branch, `deploy-production.yml` workflow, `workflow_run` event and `production` environment, with deployment/promote/inspect permissions restricted to this project. Tokens expire after ten minutes and are masked in logs; no long-lived Vercel token is stored in GitHub.
- Native Git auto-deploy is disabled in project settings and `vercel.json` so it cannot publish before CI.

The initial migration from a manual deployment temporarily uses `VERCEL_BOOTSTRAP_DEPLOYMENT_ID` and `VERCEL_BOOTSTRAP_GIT_SHA`. They identify one audited deployment and its matching Git commit. Remove both variables after the first successful workflow promotion. They must remain absent during normal operation.

## Failures and recovery

For a test/build failure, fix the branch and push again. For a transient deployment failure, rerun CI for the latest branch commit; its completed run triggers the deployment gate again. Re-running the deployment workflow also rechecks the original CI run and current branch SHA.

If production was changed outside this pipeline, preserve its source and reconcile it into Git before restoring the release path. Do not substitute another bootstrap deployment merely to bypass drift detection. Emergency rollback is an owner/admin operation: restore a known compatible deployment, preserve the incident evidence, then reconcile Git and CI before the next release. No database rollback or migration runs automatically.

Native auto-deploy is disabled, but Vercel owners/admins retain manual deployment privileges. They must follow this procedure; this workflow cannot remove an owner's platform permissions. A manual deployment without the verified commit metadata blocks subsequent automatic releases.

References: [Vercel OIDC](https://vercel.com/docs/cli/oidc), [Git configuration](https://vercel.com/docs/project-configuration/git-configuration), [GitHub workflow_run](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflow_run).
