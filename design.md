# Aurora Finance App — visual system

Reference: user-supplied financial dashboard screenshot, 2026-11-12. Structural inspiration only; no crypto features or source artwork are copied.

## Direction

Dense financial workbench. Graphite surfaces, fine borders, lime as the primary accent and lavender for comparison data. Asymmetric bento grid on the summary; shared typography, controls and surface treatment across the application tabs. Maintain Aurora branding and Portuguese copy.

## Typography and tokens

Use the native SF Pro/system family already selected for the app. Financial totals use system monospace and tabular numerals. Runtime tokens are defined once in `dist/tokens.css`; root `tokens.css` imports that file for portable reuse. The existing component token names remain aliases to the new palette. Light mode retains equivalent contrast.

## Components

Desktop sidebar, compact page heading, month selector, primary action, financial cards, daily activity, accumulated realized balance, category distribution and pending bills. All chart values derive from the selected profile and month. Pending entries never contribute to realized balances. Empty and negative balances remain explicit; no invented performance percentages, accounts or investments.

## Interaction

Existing routes, forms, authentication, salary editing, synchronization and inactivity lock remain intact. Preserve floating labels and meaningful inline errors. Show keyboard focus immediately. Retain chart entrance animations, with reduced-motion alternatives. Provide a native details table for the daily chart data. Minimum touch targets: 44px.

## Responsive behavior

Desktop uses a 12-column summary grid. Tablet uses two columns. Phone uses one column and the existing menu drawer. Long names and large currency values wrap safely. Tables scroll within their own container rather than overflowing the viewport.

## Savings goals

Goals use the existing card system and a labelled native progress bar, with lime and lavender accents. Always show the actual reserved amount and target beside the progress. Completed and overdue states have text labels. Goal records span all months, so this tab has no month filter. Optional deadline fields and manual contribution forms reuse floating labels, inline validation and the existing authenticated save flow. Contributions never alter cash flow. Saved goals and contribution history belong to the profile and participate in backups.

## Privacy and discovery

Authenticated screens serve account data only after authentication. SEO review must not weaken these boundaries or index private financial content. Preserve the public login metadata; do not add fictional product claims or financial advice for search engines.
