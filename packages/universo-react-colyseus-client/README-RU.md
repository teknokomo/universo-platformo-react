# @universo-react/colyseus-client

Workspace-обертка для `@colyseus/sdk@0.17.43`.

Пакет намеренно оставляет тонкую entry-точку и реэкспортирует публичный API Colyseus JavaScript/TypeScript client SDK:

```ts
export * from '@colyseus/sdk'
```

Upstream SDK совместим с browser и Node-окружениями, но реестр пакетов метахаба сейчас предоставляет эту обёртку как client/browser-targeted runtime package.

Обёртка сохраняет регистрацию встроенных сериализаторов `schema` и `none` из entrypoint SDK в browser-сборках с tree shaking. Browser bundle audit проверяет эти регистрации вместе с единственным экземпляром Schema runtime.

## Совместимость Schema runtime

Wrapper напрямую объявляет `@colyseus/schema@4.0.31`. Root PNPM override и Vite dedupe/prebundle конфигурация core frontend удерживают внутренности SDK и прямые Schema imports на одном физическом browser runtime. Focused tests покрывают golden encode/decode bytes, collections, incremental `StateView` growth, `ArraySchema` reindex/append patches, физическое разрешение модулей и real browser bundle single-copy audit.
