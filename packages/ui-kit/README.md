# ui-kit — shared React component library

One component set for all four apps; WCAG 2.1 AA (UI-44) is a component-level guarantee, not an app-level afterthought.

- Socket.IO client wrapper (typed `EventEnvelope` subscription with `X-Last-Event-Id` replay — ADR-006)
- Global states: loading skeletons (UI-39), empty states (UI-40), error/retry (UI-41), toasts (UI-42), connectivity indicator (UI-43)
- i18n runtime (bn/en, RTL-ready) + localized money/date (TEC-10)
- Domain widgets: availability badge (UI-17), allergy callout (UI-23), ticket aging colors (UI-19), quick-reply chips (UI-11)
- Theming per branch (persona color) from `branch.voice_config`
