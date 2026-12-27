# People

**What a person can do:** make an organization, choose between organizations, and invite, change and remove the people in it.

```sh
pnpm verify:sign-in --commit "$COMMIT" --flows organizations,people
```

| Check | It passes when |
| --- | --- |
| [organizations](organizations.md) | choosing and switching works, and one organization's people are never shown in another |
| [people](journeys.md#people-receipt) | the browser, request and storage rows pass on both hosts |

On staging, `/organization-admin` must show the real workspaces and the real change records ([RELEASE.md](../../../../RELEASE.md) section 3).

**It does not show:** mail delivery, or an organization as large as a real one.
