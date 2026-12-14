## Summary

Describe the user-visible or operational change.

## Scope

- [ ] Product behavior
- [ ] API or data contract
- [ ] Database migration
- [ ] Documentation

## Verification

- [ ] `pnpm check`
- [ ] `pnpm security:preflight` and `pnpm security:index` after staging
- [ ] `pnpm test`
- [ ] `pnpm --filter @squirrel/web build` (when web code changed)
- [ ] I tested the relevant workflow with demo or synthetic data

## Safety and data

- Tenant and warehouse scope checked:
- Permission checks checked:
- Audit/idempotency/rollback behavior checked:
- New secrets or external network access:
