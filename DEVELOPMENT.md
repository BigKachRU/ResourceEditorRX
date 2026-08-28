# Разработка ResourceEditorRX

## Быстрый старт

1. Установите Node.js актуальной LTS-версии.
2. Выполните `npm ci`.
3. Запустите `npm run compile` и `npm run lint`.
4. Нажмите `F5` в Visual Studio Code, чтобы открыть Extension Development Host.

## Проверки сборки

- `npm test` — компиляция, lint и тесты в изолированном экземпляре VS Code;
- `npm run package:vsix` — сборка `dist/ResourceEditorRX.vsix`;
- `npm run install:extension` — сборка и установка VSIX через VS Code CLI.

Точка входа расширения находится в `src/extension.ts`, тесты — в `src/test`.
