# ResourceEditorRX

Расширение Visual Studio Code для редактирования парных файлов ресурсов Directum RX.

## Редактор ресурсов ResourceEditorRX

Команда `ResourceEditorRX: открыть парный редактор` открывает таблицу для одновременного редактирования пары файлов Resources:

- `*.resx`;
- `*.ru.resx`.

Команда доступна из Command Palette, контекстного меню Explorer и заголовка редактора для `.resx` файлов. Также редактор можно выбрать через `Open With...` как `ResourceEditorRX`.

В таблице можно фильтровать строки по ключу и значениям, редактировать оба значения рядом, добавлять новый ключ и сохранять изменения сразу в оба файла. Если парный файл отсутствует, расширение предложит создать его с теми же ключами и пустыми значениями.

## Поиск значений RESX

Команда `ResourceEditorRX: найти по значению` ищет введенный фрагмент внутри значений всех `.resx` файлов workspace и открывает выбранный результат на найденной строке.

## Установка в VS Code

Для сборки нужен Node.js 20.19 или новее (рекомендуется актуальная LTS-версия).

Для сборки VSIX и установки расширения в найденные инсталляции VS Code:

```powershell
npm run install:extension
```

Для установки в конкретный VS Code:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-extension.ps1 -CodePath "C:\Path\To\VS Code\bin\code.cmd"
```

Для установки в конкретные профили:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-extension.ps1 -Profile "RX", "Default"
```

Для проверки без установки:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install-extension.ps1 -SkipBuild -DryRun
```

Скрипт использует Node из `PATH` или portable Node из `.ds\.tools\node`, выполняет компиляцию, собирает `dist\ResourceEditorRX.vsix` и устанавливает его через VS Code CLI.

## Обновление каркаса расширения

Исходный каркас был создан генератором VS Code Extension. Для повторного запуска генератора установите актуальные Yeoman и `generator-code`:

```powershell
npm install --global yo generator-code
yo code
```

Генератор нужен только для создания нового каркаса и не является зависимостью сборки этого расширения.
