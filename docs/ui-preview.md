# UI preview

Run `pnpm install --frozen-lockfile`, then `pnpm dev:preview` and open
<http://127.0.0.1:3217/ui-preview>. No account or environment variables are
needed. The command binds to loopback and starts a dedicated development mode.
If file watching fails, use `WATCHPACK_POLLING=true pnpm dev:preview`.
The route is available only in development with `PERMINISTER_UI_PREVIEW=1`.

Use the screen and scenario controls to inspect synthetic route states. The gallery uses the real authenticated dashboard shell, including route-aware breadcrumbs, global navigation, and organization switching, with a synthetic route context and fictional `.test` addresses. `ui-preview-kit` supplies the shared preview controls.

| Scenario control | Coverage |
| --- | --- |
| Populated / empty | Default data and empty states across supported pages |
| Owner / admin / member | Role-specific navigation and management controls |
| Platform admin | Operations navigation and active route |
| Long organization names | Organization switcher, breadcrumbs, and product names |
| High-volume lists | Members, products, API keys, invitations, activity, and permission sets |
| Pending / expired invitation | Invitation list status and long row content |
| Revoked key / disabled permission | Revoked API key and disabled access-grant states |
| Unverified account | Profile verification prompt |
| Form validation / access denied | Product setup form guidance and denied-access notice |
| Permission set save error | Populated edit form with an inline save error and retained field values |
| No organizations / pending request | Authenticated shell with no organization and request history |

The gallery uses the application's production components:

| Screens                                                                                                   | Coverage                                                                         |
| --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `overview`, `products`, `members`, `keys`                                                                 | Summary, product catalog, organization members and synthetic API keys            |
| `settings`, `activity`, `profile`, `sessions`                                                             | Organization settings, activity, account details and signed-in devices           |
| `product-overview`, `product-move`, `product-people`, `product-member`, `product-access`, `product-roles` | Details, private moves, members, member details, permissions and permission sets |
| `product-clients`, `client-edit`, `product-keys`, `product-activity`                                      | Populated/empty client list, client settings, keys and activity                  |
| `product-new`, `product-role-new`, `product-role-edit`                                                    | Product and permission set forms, including editing                              |
| `product-client-new`, `product-invite`, `product-access-new`                                              | App client, invitation, and permission grant forms                               |
| `key-new`, `organization-new`                                                                             | API key and organization request forms                                           |
| `operations`, `operations-accounts`, `operations-account-edit`                                            | Platform admin links, account controls, and account details form                 |

Run `pnpm run health:responsive` to check the long-breadcrumb and high-volume
member fixtures at 320, 390, 768, 1024, and 1280 pixels in light and dark
themes. The Playwright check runs against the isolated preview server and
guards horizontal overflow, dashboard header overlap, and responsive shell
padding and heading spacing. CI runs it for pushes and pull requests.

Inputs, dropdowns, display controls and confirmation dialogs can be inspected.
Submissions are stopped before component handlers run, and dashboard links do
not navigate. The preview mode also rejects write requests through the
application proxy, including before the page hydrates. Nothing is persisted.
Product website lookup and creation cannot complete. The invitation section
reflects local mail configuration; without mail it shows the unavailable state.

The existing public pages can be opened directly on the same server: `/`,
`/privacy`, `/developers`, `/developers/getting-started`, `/developers/api-keys`,
`/developers/permissions`, `/developers/storage`, `/login`, `/register` and
`/forgot-password`. These are their real routes, not fixtures. Preview mode
rejects writes, but they can still perform reads; use only an isolated local
configuration without real service credentials or data. Never expose this server
to a network. The browser guard is not a security boundary.

Fixtures are in `src/app/ui-preview/fixtures.ts` and the scenario composition is
in `src/app/ui-preview/page.tsx`. Keep fixtures synthetic, avoid data-service
calls, and keep the guard on every preview route. Successful mutations, mail
delivery, and third-party data remain outside the gallery. Review the pages at
desktop and mobile widths; this is a visual development aid, not an authentication
bypass or a substitute for end-to-end tests.

## Route map

The mapping below names each page route and the closest gallery screen. Each
screen reuses the page's principal production components and authenticated shell;
its user, route context, notices, and data are synthetic. `populated` and `empty`
apply where the corresponding screen has both fixtures. Buttons and links that
would leave the gallery are disabled.

| Application route                                                                                    | Preview or limitation                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/dashboard`                                                                                         | Redirect only: chooses an organization or request history from the authenticated session.                                                                                                                                                                                                               |
| `/dashboard/new-organization`                                                                        | `organization-requests`: request history; `/ui-preview/request` shows the no-organization shell with empty history.                                                                                                                                                                                     |
| `/dashboard/new-organization/new`                                                                    | `organization-new`: verified, no-pending request form.                                                                                                                                                                                                                                                  |
| `/dashboard/operations`                                                                              | `operations`: section links.                                                                                                                                                                                                                                                                            |
| `/dashboard/operations/accounts`                                                                     | `operations-accounts`: account controls.                                                                                                                                                                                                                                                                |
| `/dashboard/operations/accounts/[subjectId]/edit`                                                    | `operations-account-edit`: separate account details form.                                                                                                                                                                                                                                               |
| `/dashboard/operations/activity`                                                                     | `operations-activity`: feed and pagination.                                                                                                                                                                                                                                                             |
| `/dashboard/operations/legacy-access`                                                                | `operations-legacy-access`: counts and confirmation.                                                                                                                                                                                                                                                    |
| `/dashboard/operations/organization-requests`                                                        | `operations-requests`: pending requests.                                                                                                                                                                                                                                                                |
| `/dashboard/operations/shared-products`                                                              | `operations-shared-products`: publisher transfer controls.                                                                                                                                                                                                                                              |
| `/dashboard/[organizationId]`                                                                        | `overview`: summary, product cards, members and recent activity.                                                                                                                                                                                                                                        |
| `/dashboard/[organizationId]/products`                                                               | `products`: organization catalog; shared catalog data is empty.                                                                                                                                                                                                                                         |
| `/dashboard/[organizationId]/products/new`                                                           | `product-new`: website lookup and manual-entry UI; lookup cannot complete.                                                                                                                                                                                                                              |
| `/dashboard/[organizationId]/people`                                                                 | `members`: organization member list; invitation history omitted.                                                                                                                                                                                                                                        |
| `/dashboard/[organizationId]/people/invite`                                                          | `organization-invite`: local mail configuration determines availability.                                                                                                                                                                                                                                |
| `/dashboard/[organizationId]/api-keys`                                                               | `keys`: synthetic active and revoked key records and product links.                                                                                                                                                                                                                                     |
| `/dashboard/[organizationId]/api-keys/new`                                                           | `key-new`: creation form with an eligible product.                                                                                                                                                                                                                                                      |
| `/dashboard/[organizationId]/activity`                                                               | `activity`: activity feed; pagination omitted.                                                                                                                                                                                                                                                          |
| `/dashboard/[organizationId]/settings`                                                               | `settings`: organization name form.                                                                                                                                                                                                                                                                     |
| `/dashboard/[organizationId]/profile`                                                                | `profile`: account details form.                                                                                                                                                                                                                                                                        |
| `/dashboard/[organizationId]/sessions`                                                               | `sessions`: current and other session records.                                                                                                                                                                                                                                                          |
| `/dashboard/[organizationId]/access`                                                                 | Redirect only to organization products.                                                                                                                                                                                                                                                                 |
| `/dashboard/[organizationId]/products/[productId]`                                                   | `product-overview`: details, visibility and publisher transfer; `product-move`: private move flow with confirmation.                                                                                                                                                                                    |
| `/dashboard/[organizationId]/products/[productId]/people`                                            | `product-people`: members and synthetic pending invitation.                                                                                                                                                                                                                                             |
| `/dashboard/[organizationId]/products/[productId]/people/[subjectId]`                                | `product-member`: synthetic account details and product access role assignment.                                                                                                                                                                                                                         |
| `/dashboard/[organizationId]/products/[productId]/people/invite`                                     | `product-invite`: local mail configuration determines availability.                                                                                                                                                                                                                                     |
| `/dashboard/[organizationId]/products/[productId]/access`                                            | `product-access`: active and disabled synthetic grants, plus empty state.                                                                                                                                                                                                                               |
| `/dashboard/[organizationId]/products/[productId]/access/new`                                        | `product-access-new`: grant form with synthetic eligible members.                                                                                                                                                                                                                                       |
| `/dashboard/[organizationId]/products/[productId]/roles`                                             | `product-roles`: synthetic roles and empty catalog.                                                                                                                                                                                                                                                     |
| `/dashboard/[organizationId]/products/[productId]/roles/new`                                         | `product-role-new`: permission-set form.                                                                                                                                                                                                                                                                |
| `/dashboard/[organizationId]/products/[productId]/roles/[accessRoleId]/edit`                         | `product-role-edit`: editing form; choose `Permission set save error` to see the inline error.                                                                                                                                                                                                          |
| `/dashboard/[organizationId]/products/[productId]/clients`                                           | `product-clients`: synthetic app client list.                                                                                                                                                                                                                                                           |
| `/dashboard/[organizationId]/products/[productId]/clients/new`                                       | `product-client-new`: creation form.                                                                                                                                                                                                                                                                    |
| `/dashboard/[organizationId]/products/[productId]/clients/[clientId]/edit`                           | `client-edit`: populated settings form.                                                                                                                                                                                                                                                                 |
| `/dashboard/[organizationId]/products/[productId]/api-keys`                                          | `product-keys`: synthetic active and revoked keys.                                                                                                                                                                                                                                                      |
| `/dashboard/[organizationId]/products/[productId]/api-keys/new`                                      | `product-key-new`: eligible product creation form.                                                                                                                                                                                                                                                      |
| `/dashboard/[organizationId]/products/[productId]/activity`                                          | `product-activity`: synthetic activity and empty feed; no pagination.                                                                                                                                                                                                                                   |
| `/`, `/privacy`, `/developers` and its `getting-started`, `api-keys`, `permissions`, `storage` pages | Direct public routes on the preview server.                                                                                                                                                                                                                                                             |
| `/login`, `/register`, `/forgot-password`                                                            | Direct public routes; submissions are blocked in preview mode.                                                                                                                                                                                                                                          |
| `/accept-invitation`, `/verify-email`, `/reset-password`                                             | Direct routes can show missing/invalid-token states. `auth-verify` and `auth-reset` show token-present production forms with a nonfunctional synthetic token; no successful redemption is simulated. `/ui-preview/auth?view=invitation` shows signed-in ready and invalid states with synthetic inputs. |
| `/oauth/authorize`                                                                                   | `/ui-preview/auth?view=authorization` shows ready and invalid states, `&state=loading` shows a loading screen, and `&state=consent` shows synthetic resource/scope approval; it won't validate a client or perform a callback.                                                                          |

API endpoints and action handlers are not gallery pages. Next.js loading files
are transient route fallbacks; the authorization loading component can be
inspected with synthetic data at
`/ui-preview/auth?view=authorization&state=loading`. Successful writes, email
delivery, one-time secrets and OAuth callbacks require real service state and
are deliberately not exercised by this isolated gallery.
