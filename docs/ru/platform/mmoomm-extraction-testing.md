# Тестирование и доказательства MMOOMM extraction

Репозиторий MMOOMM владеет authoring-источниками, детерминированным generator plan и repository write-back. Platformo владеет browser/API-интеграцией, публикацией, runtime-хостингом, тестовой инфраструктурой и evidence. Все команды выполняются локально; push, PR, публикация и изменение истории требуют отдельного разрешения.

## Быстрые проверки

Запустите проверку classifier для каждого изменения:

```bash
pnpm test:mmoomm-extraction-classifier
```

Integration и full gates дополнительно запускают набор extraction-инструментов:

```bash
pnpm test:mmoomm-extraction:performance
pnpm test:mmoomm-extraction:rollback
pnpm test:mmoomm-extraction:evidence
pnpm test:e2e:env-policy
pnpm test:mmoomm-extraction:app-gate-wrapper
pnpm test:mmoomm-extraction:shadow-unit
pnpm test:mmoomm-extraction:runtime-ux
pnpm test:mmoomm-extraction:behavior-contract
pnpm test:mmoomm-extraction:fixed-value-contract
pnpm test:mmoomm-extraction:response-contract
```

Classifier workflow устанавливает frozen dependencies, проверяет решение и выбирает downstream gate. Изменения пакетов запускают отфильтрованные тесты и сборку для затронутых пакетов, их dependencies и dependents; изменения MMOOMM/E2E запускают integration package, fixture-contract и extraction-tooling gates; docs-only изменения запускают проверки документации. Изменения root, lockfile, workflow, unknown paths, oversized diff и невалидные решения переводят запуск в полный workspace build/test, fixture-contract, extraction-tooling и documentation gate.

## Shadow generator gate

Подготовьте и проверьте реальный product plan до запуска Supabase:

```bash
pnpm run prepare:mmoomm-shadow-plan
```

Запустите browser gate на выделенном локальном E2E-профиле Supabase:

```bash
pnpm run test:e2e:mmoomm-shadow-generator:local-supabase
```

Gate выполняет все 30 declarative-шагов через существующие Platformo primitives, проверяет source/payload hashes и compatibility locks до side effects, публикует оба проекта, проверяет runtime UX и сравнивает экспортированный snapshot с tracked fixture. Этот продуктовый shadow-путь является единственным каноническим генератором: `UPDATE_MMOOMM_APP_FIXTURE=1` атомарно promotes валидированный snapshot в `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json`; без флага tracked fixture должен оставаться неизменным.

Compatibility app gate один раз собирает Platformo и Editor на выделенном минимальном E2E-стеке Supabase. Затем он проверяет PlayCanvas script parser и runtime UX, подготавливает product-owned plan, выполняет 30-шаговый shadow authoring journey и сравнивает созданный snapshot с tracked fixture. Browser-сценарии на свежем fixture проверяют экономику и изоляцию кошельков, mining, вход и движение в runtime, product parity, сохранение/экспорт/повторный импорт/публикацию в Editor, конфликты checksum между двумя сессиями при одновременном изменении сцены, project sourcefiles, CRUD assets и авторизацию owner/admin/editor/member/non-member. Runner останавливает E2E-стек, если запустил его сам; fixture-сценарии изолируются reset-процедурой gate:

```bash
pnpm run test:e2e:mmoomm-app-gate:local-supabase
```

## Локальный запуск извлечённого продукта

Из репозитория Platformo запустите MMOOMM с локальной базой без её сброса:

```bash
pnpm run start:mmoomm:local-supabase:minimal
```

Команда собирает Platformo и соседний репозиторий `../universo-mmoomm-playcanvas`, вычисляет доверенные идентификаторы адаптера и digest продукта, запускает минимальный локальный Supabase и передаёт адаптер только процессу Platformo. Allowlist адаптера не записывается в env-файл. При первом запуске установите зависимости обоих репозиториев:

```bash
pnpm run start:mmoomm:local-supabase:minimal -- --install
```

Для такой же полной переустановки MMOOMM и сброса локальной development-базы используйте отдельную команду продукта:

```bash
pnpm run start:mmoomm:allclean:local-supabase:minimal
```

`pnpm start:allclean:local-supabase:minimal` остается общей командой чистого запуска только Platformo и не собирает и не загружает MMOOMM.

Platformo закрепляет продукт и нейтральные контракты на Git-коммитах. При локальном запуске соседний checkout продукта собирается для runtime-адаптера; репозиторий контрактов используется на закреплённой Git-ревизии, а не как live workspace. Чтобы проверить другую ревизию контрактов, обновите SHA зависимости и lockfile.

В разделе Metahubs выберите Import Configuration и файл `tools/fixtures/metahubs-mmoomm-shadow-snapshot.json`. Импорт создаст метахаб и его публикацию. Создайте приложение на основе этой публикации или подключите публикацию к приложению, затем откройте приложение и используйте MMOOMM runtime. Снапшот генерируется из репозитория продукта; используйте его как fixture для импорта и не редактируйте вручную.

## Измерения

Performance CLI требует три чистых репозитория на immutable commit SHA и структурированную integration-команду:

```bash
node tools/testing/mmoommExtractionPerformance.mjs \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --output /absolute/new-output-directory \
  --integration-command '["pnpm","run","test:e2e:mmoomm-extraction-roundtrip:local-supabase"]'
```

Инструмент создаёт два изолированных clone/store/cache-окружения, последовательно выполняет cold/warm install/build/test, фиксирует full/focused Turbo coverage и требует два успешных integration-измерения. Dirty worktrees и отсутствующее integration evidence блокируют успех.

## Rollback

Rollback выполняется в отдельном preserve-only запуске. Он никогда не выполняет full reset, manifest cleanup или удаление Playwright-артефактов:

```bash
node tools/testing/mmoommExtractionRollback.mjs \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --platformo-revision <40-hex-sha> \
  --mmoomm-revision <40-hex-sha> \
  --contracts-revision <40-hex-sha> \
  --fixture /absolute/path/previous-fixture.json \
  --output /absolute/new-rollback-directory \
  --preserve-run-id rollback-001 \
  --integration-command '["pnpm","test:mmoomm-extraction:rollback:local-supabase"]'
```

Integration-команда должна импортировать/создать предыдущий fixture, проверить runtime и записать evidence с совпадающими before/after sentinel-массивами rows, metahubs и applications. Runner проверяет fingerprints источников и fixture до и после. Destructive reset/nuke-команды отклоняются.

## Evidence manifests

Используйте evidence runner для закоммиченных чистых ревизий:

```bash
node tools/testing/evidence/runMmoommExtractionEvidence.mjs \
  --test-id P-01 \
  --requirement-id RQ-02 \
  --platformo /absolute/path/platformo \
  --mmoomm /absolute/path/mmoomm \
  --contracts /absolute/path/contracts \
  --environment linux-x64 \
  --supabase-mode local-minimal-dedicated \
  --cache-state cold \
  --output tools/testing/evidence/mmoomm-extraction/P-01.json \
  -- pnpm run test:e2e:mmoomm-extraction-roundtrip:local-supabase
```

Passed manifest требует exit code 0. Failed evidence требует ненулевой exit code; skipped или blocked evidence требует причины. Screenshot-записи содержат locale, theme, viewport, относительный artifact path и SHA-256. Существующие manifests не перезаписываются.
