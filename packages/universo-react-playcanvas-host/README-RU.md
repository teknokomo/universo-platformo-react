# @universo-react/playcanvas-host

Общий жизненный цикл PlayCanvas canvas и загрузчик опубликованных скриптов для приложений Universo Platformo.

## Граница пакета

Пакет управляет жизненным циклом движка в браузере, изменением размера и передачей управления камерой, host bridge и загрузкой опубликованных скриптов. Перед импортом он проверяет SHA-256 артефактов скриптов, а при завершении очищает движок, обработчики событий, наблюдатели и продуктовый адаптер. Игровая логика остаётся в продуктовом адаптере.

Host contract поступает из `@teknokomo/platformo-react-contracts/playcanvas/host`. Примитивы движка предоставляет `@universo-react/playcanvas-engine`, нейтральные типы runtime-манифеста — `@universo-react/types`.

## Публичный API

-   `createPlayCanvasHostRuntime` создаёт host с методами жизненного цикла `start()` и `destroy()`.
-   `PlayCanvasHostRuntimeOptions` принимает canvas, container, версионируемый адаптер, необязательные опубликованные скрипты, диагностику и callbacks жизненного цикла. Если нужно проверить поддержку WebGL2 до создания продуктового адаптера, передайте результат через `webgl2Available`; иначе host проверит WebGL2 на отдельном canvas размером 1×1 и по возможности освободит контекст через `WEBGL_lose_context`.
-   `PLAYCANVAS_HOST_CONTRACT_VERSION` и типы `PlayCanvasHostAdapter`, bridge, intent, participant, scene object, script entity и vector задают нейтральную границу адаптера.
-   Из entry point экспортируются загрузка скриптов, проверка SHA-256, вспомогательные функции adapter bridge, идентификатор canvas и vector utilities.

## Минимальный жизненный цикл

```ts
import { createPlayCanvasHostRuntime } from '@universo-react/playcanvas-host'

const host = createPlayCanvasHostRuntime({ canvas, container, adapter })
await host.start()
// При размонтировании виджета:
host.destroy()
```

Адаптер должен соответствовать `PLAYCANVAS_HOST_CONTRACT_VERSION`. Имена скриптов должны быть уникальными; перед импортом каждого скриптового артефакта host проверяет SHA-256 из манифеста.

## Сборка и тестирование

При отдельной сборке сначала соберите движок, затем host:

```bash
pnpm --filter @universo-react/playcanvas-engine build
pnpm --filter @universo-react/playcanvas-host build
pnpm --filter @universo-react/playcanvas-host test
pnpm --filter @universo-react/playcanvas-host lint
```
