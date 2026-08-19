import * as path from 'path';
import * as vscode from 'vscode';

const resources_editor_view_type = 'resourceeditorrx.resourcesEditor';
const default_resource_suffix = '.resx';
const russian_resource_suffix = '.ru.resx';
const max_search_results = 1000;

interface resource_pair {
	default_uri: vscode.Uri;
	russian_uri: vscode.Uri;
}

interface resource_entry {
	key: string;
	value: string;
	value_start: number;
	value_end: number;
	replace_start: number;
	replace_end: number;
	is_self_closing: boolean;
	value_tag_attributes: string;
}

interface resource_file {
	uri: vscode.Uri;
	text: string;
	entries: Map<string, resource_entry>;
	newline: string;
	indent: string;
}

interface resource_row {
	key: string;
	default_value: string;
	russian_value: string;
	exists_in_default: boolean;
	exists_in_russian: boolean;
}

interface webview_message {
	type: string;
	rows?: resource_row[];
	target?: string;
}

interface search_result {
	uri: vscode.Uri;
	key: string;
	value: string;
	value_start: number;
	value_end: number;
}

interface search_quick_pick_item extends vscode.QuickPickItem {
	result: search_result;
}

export function activate(context: vscode.ExtensionContext) {
	add_resources_commands(context);
}

export function deactivate() {}

function add_resources_commands(context: vscode.ExtensionContext) {
	const editor_sessions = new resources_editor_session_registry();
	const provider = new paired_resources_custom_editor_provider(editor_sessions);
	const custom_editor = vscode.window.registerCustomEditorProvider(resources_editor_view_type, provider, {
		webviewOptions: {
			retainContextWhenHidden: true,
		},
		supportsMultipleEditorsPerDocument: false,
	});

	const open_resource_editor_command = vscode.commands.registerCommand('resourceeditorrx.openResourceEditor', async (uri?: vscode.Uri) => {
		const selected_uri = get_selected_resx_uri(uri);
		if (!selected_uri) {
			vscode.window.showWarningMessage('Откройте или выберите файл .resx.');
			return;
		}

		await vscode.commands.executeCommand('vscode.openWith', selected_uri, resources_editor_view_type);
	});

	const search_resx_value_command = vscode.commands.registerCommand('resourceeditorrx.searchResxValue', search_resx_value);

	add_vscode_api_handlers(context, editor_sessions);
	context.subscriptions.push(editor_sessions, custom_editor, open_resource_editor_command, search_resx_value_command);
}

function add_vscode_api_handlers(context: vscode.ExtensionContext, editor_sessions: resources_editor_session_registry): void {
	const active_editor_handler = vscode.window.onDidChangeActiveTextEditor(editor => {
		void update_active_resource_context(editor?.document.uri);
	});

	const saved_document_handler = vscode.workspace.onDidSaveTextDocument(document => {
		if (is_resx_uri(document.uri)) {
			void editor_sessions.refresh_by_uri(document.uri, 'Файл сохранен во внешнем редакторе.');
		}
	});

	const resources_watcher = vscode.workspace.createFileSystemWatcher('**/*.resx');
	const changed_resource_handler = resources_watcher.onDidChange(uri => {
		void editor_sessions.refresh_by_uri(uri, 'Файл изменен на диске.');
	});

	const created_resource_handler = resources_watcher.onDidCreate(uri => {
		void editor_sessions.refresh_by_uri(uri, 'Файл Resources создан.');
	});

	const deleted_resource_handler = resources_watcher.onDidDelete(uri => {
		void editor_sessions.show_deleted_file(uri);
	});

	void update_active_resource_context(vscode.window.activeTextEditor?.document.uri);
	context.subscriptions.push(
		active_editor_handler,
		saved_document_handler,
		resources_watcher,
		changed_resource_handler,
		created_resource_handler,
		deleted_resource_handler
	);
}

async function update_active_resource_context(uri: vscode.Uri | undefined): Promise<void> {
	await vscode.commands.executeCommand('setContext', 'resourceeditorrx.activeResourceFile', Boolean(uri && is_resx_uri(uri)));
}

class resources_editor_session_registry implements vscode.Disposable {
	private readonly editors = new Set<paired_resources_editor>();

	public register(editor: paired_resources_editor): vscode.Disposable {
		this.editors.add(editor);
		return new vscode.Disposable(() => this.editors.delete(editor));
	}

	public async refresh_by_uri(uri: vscode.Uri, status: string): Promise<void> {
		const refresh_tasks = Array.from(this.editors)
			.filter(editor => editor.has_uri(uri))
			.map(editor => editor.refresh(status));

		await Promise.all(refresh_tasks);
	}

	public async show_deleted_file(uri: vscode.Uri): Promise<void> {
		const message = `Файл Resources удален: ${path.basename(uri.fsPath)}.`;
		const notify_tasks = Array.from(this.editors)
			.filter(editor => editor.has_uri(uri))
			.map(editor => editor.show_error(message));

		await Promise.all(notify_tasks);
	}

	public dispose(): void {
		this.editors.clear();
	}
}

class paired_resources_custom_editor_provider implements vscode.CustomTextEditorProvider {
	public constructor(
		private readonly editor_sessions: resources_editor_session_registry
	) {}

	public async resolveCustomTextEditor(
		document: vscode.TextDocument,
		webview_panel: vscode.WebviewPanel,
		_token: vscode.CancellationToken
	): Promise<void> {
		const pair = get_resource_pair(document.uri);
		if (!pair) {
			webview_panel.dispose();
			return;
		}

		const has_pair = await ensure_pair_files(pair);
		if (!has_pair) {
			webview_panel.dispose();
			return;
		}

		const editor = new paired_resources_editor(webview_panel, pair);
		const session = this.editor_sessions.register(editor);
		webview_panel.onDidDispose(() => session.dispose());
		await editor.open();
	}
}

class paired_resources_editor {
	private readonly disposables: vscode.Disposable[] = [];

	public constructor(
		private readonly panel: vscode.WebviewPanel,
		private readonly pair: resource_pair
	) {}

	public async open(): Promise<void> {
		this.panel.title = `Resources: ${path.basename(this.pair.default_uri.fsPath)}`;
		this.panel.webview.options = {
			enableScripts: true,
		};

		this.panel.onDidDispose(() => this.dispose(), null, this.disposables);
		this.panel.webview.onDidReceiveMessage(message => this.handle_message(message as webview_message), null, this.disposables);

		await this.refresh_html();
	}

	public has_uri(uri: vscode.Uri): boolean {
		return is_same_uri(uri, this.pair.default_uri) || is_same_uri(uri, this.pair.russian_uri);
	}

	public async refresh(status = ''): Promise<void> {
		await this.refresh_html(status);
	}

	public async show_error(message: string): Promise<void> {
		await this.panel.webview.postMessage({ type: 'error', text: message });
	}

	private dispose(): void {
		while (this.disposables.length > 0) {
			const disposable = this.disposables.pop();
			disposable?.dispose();
		}
	}

	private async handle_message(message: webview_message): Promise<void> {
		try {
			if (message.type === 'save') {
				await this.save_rows(message.rows ?? []);
				await this.refresh_html('Сохранено.');
				return;
			}

			if (message.type === 'reload') {
				await this.refresh_html('Перезагружено.');
				return;
			}

			if (message.type === 'open_file') {
				await this.open_file(message.target);
				return;
			}
		} catch (error) {
			const message_text = error instanceof Error ? error.message : String(error);
			await this.panel.webview.postMessage({ type: 'error', text: message_text });
			vscode.window.showErrorMessage(message_text);
		}
	}

	private async refresh_html(status = ''): Promise<void> {
		const rows = await load_resource_rows(this.pair);
		this.panel.webview.html = get_resource_editor_html(this.panel.webview, this.pair, rows, status);
	}

	private async save_rows(rows: resource_row[]): Promise<void> {
		const normalized_rows = normalize_rows(rows);
		const duplicate_keys = get_duplicate_keys(normalized_rows);
		if (duplicate_keys.length > 0) {
			throw new Error(`Повторяются ключи ресурсов: ${duplicate_keys.join(', ')}.`);
		}

		const default_file = await read_resource_file(this.pair.default_uri);
		const russian_file = await read_resource_file(this.pair.russian_uri);
		const default_text = apply_rows_to_resx(default_file, normalized_rows, row => row.default_value);
		const russian_text = apply_rows_to_resx(russian_file, normalized_rows, row => row.russian_value);

		await write_text_file(this.pair.default_uri, default_text);
		await write_text_file(this.pair.russian_uri, russian_text);
		vscode.window.showInformationMessage('Файлы Resources сохранены.');
	}

	private async open_file(target: string | undefined): Promise<void> {
		const uri = target === 'russian' ? this.pair.russian_uri : this.pair.default_uri;
		const document = await vscode.workspace.openTextDocument(uri);
		await vscode.window.showTextDocument(document, vscode.ViewColumn.Beside);
	}
}

async function search_resx_value(): Promise<void> {
	const search_text = await vscode.window.showInputBox({
		title: 'Поиск значения в RESX',
		prompt: 'Введите фрагмент значения ресурса.',
		placeHolder: 'Например: Документ подписан',
		ignoreFocusOut: true,
	});

	if (search_text === undefined) {
		return;
	}

	const trimmed_search_text = search_text.trim();
	if (!trimmed_search_text) {
		vscode.window.showWarningMessage('Введите непустое значение для поиска.');
		return;
	}

	const results = await vscode.window.withProgress({
		location: vscode.ProgressLocation.Notification,
		title: 'Поиск по значениям .resx...',
		cancellable: false,
	}, async () => find_resx_value_results(trimmed_search_text));

	if (results.length === 0) {
		vscode.window.showInformationMessage('Значение в .resx не найдено.');
		return;
	}

	const items = results.map<search_quick_pick_item>(result => ({
		label: result.key,
		description: vscode.workspace.asRelativePath(result.uri, false),
		detail: trim_for_quick_pick(result.value),
		result,
	}));

	const picked = await vscode.window.showQuickPick(items, {
		placeHolder: `Найдено: ${results.length}`,
		matchOnDescription: true,
		matchOnDetail: true,
	});

	if (!picked) {
		return;
	}

	await open_search_result(picked.result);
}

async function find_resx_value_results(search_text: string): Promise<search_result[]> {
	const files = await vscode.workspace.findFiles('**/*.resx', '**/{bin,obj,out,node_modules}/**');
	const normalized_search_text = search_text.toLocaleLowerCase();
	const results: search_result[] = [];

	for (const uri of files) {
		const resource_file = await read_resource_file(uri);
		for (const entry of resource_file.entries.values()) {
			if (!entry.value.toLocaleLowerCase().includes(normalized_search_text)) {
				continue;
			}

			results.push({
				uri,
				key: entry.key,
				value: entry.value,
				value_start: entry.value_start,
				value_end: entry.value_end,
			});

			if (results.length >= max_search_results) {
				vscode.window.showWarningMessage(`Найдено больше ${max_search_results} совпадений. Показаны первые ${max_search_results}.`);
				return results;
			}
		}
	}

	return results;
}

async function open_search_result(result: search_result): Promise<void> {
	const document = await vscode.workspace.openTextDocument(result.uri);
	const editor = await vscode.window.showTextDocument(document);
	const start_position = document.positionAt(result.value_start);
	const end_position = document.positionAt(result.value_end);
	const range = new vscode.Range(start_position, end_position);

	editor.selection = new vscode.Selection(start_position, end_position);
	editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
}

function get_selected_resx_uri(uri: vscode.Uri | undefined): vscode.Uri | undefined {
	if (uri && is_resx_uri(uri)) {
		return uri;
	}

	const active_document = vscode.window.activeTextEditor?.document;
	if (active_document && is_resx_uri(active_document.uri)) {
		return active_document.uri;
	}

	return undefined;
}

function is_resx_uri(uri: vscode.Uri): boolean {
	return uri.scheme === 'file' && uri.fsPath.toLocaleLowerCase().endsWith(default_resource_suffix);
}

function is_same_uri(left: vscode.Uri, right: vscode.Uri): boolean {
	return left.scheme === right.scheme && left.fsPath.toLocaleLowerCase() === right.fsPath.toLocaleLowerCase();
}

function get_resource_pair(uri: vscode.Uri): resource_pair | undefined {
	if (!is_resx_uri(uri)) {
		return undefined;
	}

	const file_path = uri.fsPath;
	const lower_file_path = file_path.toLocaleLowerCase();
	if (lower_file_path.endsWith(russian_resource_suffix)) {
		const default_path = file_path.slice(0, -russian_resource_suffix.length) + default_resource_suffix;
		return {
			default_uri: vscode.Uri.file(default_path),
			russian_uri: uri,
		};
	}

	const russian_path = file_path.slice(0, -default_resource_suffix.length) + russian_resource_suffix;
	return {
		default_uri: uri,
		russian_uri: vscode.Uri.file(russian_path),
	};
}

async function ensure_pair_files(pair: resource_pair): Promise<boolean> {
	const missing_uris: vscode.Uri[] = [];
	if (!await uri_exists(pair.default_uri)) {
		missing_uris.push(pair.default_uri);
	}

	if (!await uri_exists(pair.russian_uri)) {
		missing_uris.push(pair.russian_uri);
	}

	if (missing_uris.length === 0) {
		return true;
	}

	const missing_names = missing_uris.map(uri => path.basename(uri.fsPath)).join(', ');
	const answer = await vscode.window.showWarningMessage(
		`Не найдены парные файлы Resources: ${missing_names}. Создать их с теми же ключами и пустыми значениями?`,
		{ modal: true },
		'Создать'
	);

	if (answer !== 'Создать') {
		return false;
	}

	for (const missing_uri of missing_uris) {
		await create_missing_resx_file(pair, missing_uri);
	}

	return true;
}

async function create_missing_resx_file(pair: resource_pair, target_uri: vscode.Uri): Promise<void> {
	const source_uri = is_same_uri(target_uri, pair.default_uri) ? pair.russian_uri : pair.default_uri;
	if (!await uri_exists(source_uri)) {
		await write_text_file(target_uri, create_empty_resx_text());
		return;
	}

	const source_file = await read_resource_file(source_uri);
	const rows = Array.from(source_file.entries.keys()).map<resource_row>(key => ({
		key,
		default_value: '',
		russian_value: '',
		exists_in_default: true,
		exists_in_russian: true,
	}));

	const text = apply_rows_to_resx(source_file, rows, () => '');
	await write_text_file(target_uri, text);
}

async function uri_exists(uri: vscode.Uri): Promise<boolean> {
	try {
		await vscode.workspace.fs.stat(uri);
		return true;
	} catch {
		return false;
	}
}

async function load_resource_rows(pair: resource_pair): Promise<resource_row[]> {
	const default_file = await read_resource_file(pair.default_uri);
	const russian_file = await read_resource_file(pair.russian_uri);
	return merge_resource_rows(default_file, russian_file);
}

function merge_resource_rows(default_file: resource_file, russian_file: resource_file): resource_row[] {
	const rows_by_key = new Map<string, resource_row>();

	for (const [key, entry] of default_file.entries) {
		rows_by_key.set(key, {
			key,
			default_value: entry.value,
			russian_value: '',
			exists_in_default: true,
			exists_in_russian: false,
		});
	}

	for (const [key, entry] of russian_file.entries) {
		const existing_row = rows_by_key.get(key);
		if (existing_row) {
			existing_row.russian_value = entry.value;
			existing_row.exists_in_russian = true;
			continue;
		}

		rows_by_key.set(key, {
			key,
			default_value: '',
			russian_value: entry.value,
			exists_in_default: false,
			exists_in_russian: true,
		});
	}

	return Array.from(rows_by_key.values()).sort((left, right) => left.key.localeCompare(right.key));
}

async function read_resource_file(uri: vscode.Uri): Promise<resource_file> {
	const bytes = await vscode.workspace.fs.readFile(uri);
	const text = Buffer.from(bytes).toString('utf8');
	return {
		uri,
		text,
		entries: parse_resx_entries(text),
		newline: get_newline(text),
		indent: get_data_indent(text),
	};
}

async function write_text_file(uri: vscode.Uri, text: string): Promise<void> {
	await vscode.workspace.fs.writeFile(uri, Buffer.from(text, 'utf8'));
}

function parse_resx_entries(text: string): Map<string, resource_entry> {
	const entries = new Map<string, resource_entry>();
	const data_regex = /<data\b([^>]*)>([\s\S]*?)<\/data>/gi;
	let data_match: RegExpExecArray | null;

	while ((data_match = data_regex.exec(text)) !== null) {
		const attributes = data_match[1];
		const name_match = /\bname\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes);
		if (!name_match) {
			continue;
		}

		const raw_key = name_match[1] ?? name_match[2] ?? '';
		const key = decode_xml(raw_key);
		const block = data_match[0];
		const value_match = /<value\b([^>]*)>([\s\S]*?)<\/value>/i.exec(block);
		if (value_match) {
			const value_tag_offset = value_match.index + value_match[0].indexOf('>') + 1;
			const value_start = data_match.index + value_tag_offset;
			const raw_value = value_match[2] ?? '';

			entries.set(key, {
				key,
				value: decode_xml(raw_value),
				value_start,
				value_end: value_start + raw_value.length,
				replace_start: value_start,
				replace_end: value_start + raw_value.length,
				is_self_closing: false,
				value_tag_attributes: '',
			});
			continue;
		}

		const self_closing_value_match = /<value\b([^>]*)\/>/i.exec(block);
		if (!self_closing_value_match) {
			continue;
		}

		const tag_start = data_match.index + self_closing_value_match.index;
		const tag_end = tag_start + self_closing_value_match[0].length;
		entries.set(key, {
			key,
			value: '',
			value_start: tag_start,
			value_end: tag_start,
			replace_start: tag_start,
			replace_end: tag_end,
			is_self_closing: true,
			value_tag_attributes: normalize_value_tag_attributes(self_closing_value_match[1] ?? ''),
		});
	}

	return entries;
}

function apply_rows_to_resx(file: resource_file, rows: resource_row[], get_value: (row: resource_row) => string): string {
	const values_by_key = new Map<string, string>();
	for (const row of rows) {
		values_by_key.set(row.key, get_value(row));
	}

	let result = file.text;
	const entries_to_update = Array.from(file.entries.values())
		.filter(entry => values_by_key.has(entry.key))
		.sort((left, right) => right.value_start - left.value_start);

	for (const entry of entries_to_update) {
		const value = values_by_key.get(entry.key) ?? '';
		const replacement = get_value_replacement(file, entry, value);
		result = result.slice(0, entry.replace_start) + replacement + result.slice(entry.replace_end);
	}

	const missing_rows = rows.filter(row => !file.entries.has(row.key));
	if (missing_rows.length === 0) {
		return result;
	}

	const root_close_index = result.lastIndexOf('</root>');
	if (root_close_index < 0) {
		throw new Error(`В файле ${path.basename(file.uri.fsPath)} не найден закрывающий тег </root>.`);
	}

	const insert_text = missing_rows.map(row => format_resx_data(row.key, get_value(row), file.newline, file.indent)).join('');
	const before_root = result.slice(0, root_close_index);
	const separator = before_root.endsWith(file.newline) ? '' : file.newline;
	return before_root + separator + insert_text + result.slice(root_close_index);
}

function format_resx_data(key: string, value: string, newline: string, indent: string): string {
	const value_indent = `${indent}  `;
	return `${indent}<data name="${encode_xml_attribute(key)}" xml:space="preserve">${newline}` +
		`${value_indent}<value>${encode_xml_value(value)}</value>${newline}` +
		`${indent}</data>${newline}`;
}

function get_value_replacement(file: resource_file, entry: resource_entry, value: string): string {
	const encoded_value = encode_xml_value(value);
	if (!entry.is_self_closing) {
		return encoded_value;
	}

	if (!encoded_value) {
		return file.text.slice(entry.replace_start, entry.replace_end);
	}

	return `<value${entry.value_tag_attributes}>${encoded_value}</value>`;
}

function normalize_value_tag_attributes(attributes: string): string {
	const trimmed_attributes = attributes.trim().replace(/\/$/, '').trim();
	return trimmed_attributes ? ` ${trimmed_attributes}` : '';
}

function normalize_rows(rows: resource_row[]): resource_row[] {
	return rows
		.map(row => ({
			key: String(row.key ?? '').trim(),
			default_value: String(row.default_value ?? ''),
			russian_value: String(row.russian_value ?? ''),
			exists_in_default: Boolean(row.exists_in_default),
			exists_in_russian: Boolean(row.exists_in_russian),
		}))
		.filter(row => row.key.length > 0);
}

function get_duplicate_keys(rows: resource_row[]): string[] {
	const seen_keys = new Set<string>();
	const duplicate_keys = new Set<string>();

	for (const row of rows) {
		if (seen_keys.has(row.key)) {
			duplicate_keys.add(row.key);
			continue;
		}

		seen_keys.add(row.key);
	}

	return Array.from(duplicate_keys.values());
}

function get_newline(text: string): string {
	return text.includes('\r\n') ? '\r\n' : '\n';
}

function get_data_indent(text: string): string {
	const match = /(?:\r\n|\r|\n)([ \t]*)<data\b/i.exec(text);
	return match?.[1] ?? '  ';
}

function decode_xml(value: string): string {
	return value
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&quot;/g, '"')
		.replace(/&apos;/g, '\'')
		.replace(/&#x([0-9a-f]+);/gi, (_match: string, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
		.replace(/&#([0-9]+);/g, (_match: string, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
		.replace(/&amp;/g, '&');
}

function encode_xml_value(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;');
}

function encode_xml_attribute(value: string): string {
	return encode_xml_value(value)
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

function create_empty_resx_text(): string {
	return [
		'<?xml version="1.0" encoding="utf-8"?>',
		'<root>',
		'  <resheader name="resmimetype">',
		'    <value>text/microsoft-resx</value>',
		'  </resheader>',
		'  <resheader name="version">',
		'    <value>2.0</value>',
		'  </resheader>',
		'  <resheader name="reader">',
		'    <value>System.Resources.ResXResourceReader, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>',
		'  </resheader>',
		'  <resheader name="writer">',
		'    <value>System.Resources.ResXResourceWriter, System.Windows.Forms, Version=4.0.0.0, Culture=neutral, PublicKeyToken=b77a5c561934e089</value>',
		'  </resheader>',
		'</root>',
		'',
	].join('\r\n');
}

function trim_for_quick_pick(value: string): string {
	const compact_value = value.replace(/\s+/g, ' ').trim();
	if (compact_value.length <= 240) {
		return compact_value;
	}

	return `${compact_value.slice(0, 237)}...`;
}

function get_resource_editor_html(webview: vscode.Webview, pair: resource_pair, rows: resource_row[], status: string): string {
	const nonce = get_nonce();
	const data = JSON.stringify({
		rows,
		default_path: pair.default_uri.fsPath,
		russian_path: pair.russian_uri.fsPath,
		status,
	}).replace(/</g, '\\u003c');

	return `<!DOCTYPE html>
<html lang="ru">
<head>
	<meta charset="UTF-8">
	<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource} 'unsafe-inline'; script-src 'nonce-${nonce}';">
	<meta name="viewport" content="width=device-width, initial-scale=1.0">
	<title>Resources</title>
	<style>
		:root {
			color-scheme: light dark;
		}

		body {
			margin: 0;
			color: var(--vscode-foreground);
			background: var(--vscode-editor-background);
			font-family: var(--vscode-font-family);
			font-size: var(--vscode-font-size);
		}

		.toolbar {
			position: sticky;
			top: 0;
			z-index: 2;
			display: grid;
			grid-template-columns: minmax(220px, 1fr) auto auto auto auto auto;
			gap: 8px;
			align-items: center;
			padding: 10px 12px;
			border-bottom: 1px solid var(--vscode-panel-border);
			background: var(--vscode-sideBar-background);
		}

		input,
		textarea,
		button {
			font: inherit;
		}

		input,
		textarea {
			box-sizing: border-box;
			width: 100%;
			color: var(--vscode-input-foreground);
			background: var(--vscode-input-background);
			border: 1px solid var(--vscode-input-border, transparent);
			border-radius: 3px;
			outline: none;
		}

		input {
			height: 30px;
			padding: 4px 8px;
		}

		textarea {
			min-height: 54px;
			max-height: 220px;
			padding: 6px 8px;
			resize: vertical;
			line-height: 1.4;
		}

		input:focus,
		textarea:focus {
			border-color: var(--vscode-focusBorder);
		}

		button {
			height: 30px;
			padding: 0 10px;
			color: var(--vscode-button-foreground);
			background: var(--vscode-button-background);
			border: 0;
			border-radius: 3px;
			cursor: pointer;
			white-space: nowrap;
		}

		button.secondary {
			color: var(--vscode-button-secondaryForeground);
			background: var(--vscode-button-secondaryBackground);
		}

		button:hover {
			background: var(--vscode-button-hoverBackground);
		}

		button.secondary:hover {
			background: var(--vscode-button-secondaryHoverBackground);
		}

		.meta {
			display: grid;
			grid-template-columns: 1fr 1fr;
			gap: 8px;
			padding: 8px 12px;
			color: var(--vscode-descriptionForeground);
			border-bottom: 1px solid var(--vscode-panel-border);
			background: var(--vscode-editor-background);
		}

		.meta button {
			max-width: 100%;
			overflow: hidden;
			text-overflow: ellipsis;
		}

		.status {
			min-height: 20px;
			padding: 7px 12px;
			color: var(--vscode-descriptionForeground);
			border-bottom: 1px solid var(--vscode-panel-border);
		}

		.status.error {
			color: var(--vscode-errorForeground);
		}

		.table-wrap {
			overflow: auto;
		}

		table {
			width: 100%;
			border-collapse: collapse;
			table-layout: fixed;
		}

		th,
		td {
			padding: 8px;
			vertical-align: top;
			border-bottom: 1px solid var(--vscode-panel-border);
		}

		th {
			text-align: left;
			color: var(--vscode-descriptionForeground);
			background: var(--vscode-sideBar-background);
			font-weight: 600;
			line-height: 1.35;
		}

		.key-col {
			width: 26%;
		}

		.value-col {
			width: 37%;
		}

		.key-text {
			display: block;
			padding: 6px 0;
			overflow-wrap: anywhere;
			font-family: var(--vscode-editor-font-family);
		}

		.missing {
			display: inline-block;
			margin-top: 6px;
			color: var(--vscode-inputValidation-warningForeground);
			font-size: 0.9em;
		}

		.empty-state {
			padding: 24px 12px;
			color: var(--vscode-descriptionForeground);
		}

		@media (max-width: 900px) {
			.toolbar,
			.meta {
				grid-template-columns: 1fr;
			}

		}
	</style>
</head>
<body>
	<div class="toolbar">
		<input id="filter" type="search" placeholder="Фильтр по ключу и значениям">
		<button id="add" class="secondary" type="button">Добавить ключ</button>
		<button id="reload" class="secondary" type="button">Перезагрузить</button>
		<button id="save" type="button">Сохранить</button>
		<span id="count"></span>
	</div>
	<div class="meta">
		<button id="open-default" class="secondary" type="button" title="${escape_html(pair.default_uri.fsPath)}">${escape_html(pair.default_uri.fsPath)}</button>
		<button id="open-russian" class="secondary" type="button" title="${escape_html(pair.russian_uri.fsPath)}">${escape_html(pair.russian_uri.fsPath)}</button>
	</div>
	<div id="status" class="status">${escape_html(status)}</div>
	<div class="table-wrap">
		<table>
			<thead>
				<tr>
					<th class="key-col">Ключ</th>
					<th class="value-col">.resx</th>
					<th class="value-col">.ru.resx</th>
				</tr>
			</thead>
			<tbody id="rows"></tbody>
		</table>
		<div id="empty" class="empty-state" hidden>Нет строк для выбранного фильтра.</div>
	</div>
	<script nonce="${nonce}">
		const vscode = acquireVsCodeApi();
		const initial = ${data};
		const state = {
			rows: initial.rows.map(row => ({ ...row, is_new: false })),
			dirty: false
		};

		const filter = document.getElementById('filter');
		const rows_container = document.getElementById('rows');
		const empty = document.getElementById('empty');
		const count = document.getElementById('count');
		const status = document.getElementById('status');

		document.getElementById('add').addEventListener('click', add_row);
		document.getElementById('reload').addEventListener('click', () => vscode.postMessage({ type: 'reload' }));
		document.getElementById('save').addEventListener('click', save);
		document.getElementById('open-default').addEventListener('click', () => vscode.postMessage({ type: 'open_file', target: 'default' }));
		document.getElementById('open-russian').addEventListener('click', () => vscode.postMessage({ type: 'open_file', target: 'russian' }));
		filter.addEventListener('input', render);

		window.addEventListener('keydown', event => {
			if ((event.ctrlKey || event.metaKey) && event.key.toLocaleLowerCase() === 's') {
				event.preventDefault();
				save();
			}
		});

		window.addEventListener('message', event => {
			const message = event.data;
			if (message.type === 'error') {
				set_status(message.text, true);
			}
		});

		render();

		function add_row() {
			state.rows.unshift({
				key: '',
				default_value: '',
				russian_value: '',
				exists_in_default: false,
				exists_in_russian: false,
				is_new: true
			});
			mark_dirty();
			render();
			const key_input = rows_container.querySelector('input[data-field="key"]');
			if (key_input) {
				key_input.focus();
			}
		}

		function save() {
			const rows = state.rows
				.map(row => ({
					key: String(row.key || '').trim(),
					default_value: String(row.default_value || ''),
					russian_value: String(row.russian_value || ''),
					exists_in_default: Boolean(row.exists_in_default),
					exists_in_russian: Boolean(row.exists_in_russian)
				}))
				.filter(row => row.key.length > 0);

			const duplicate_key = find_duplicate_key(rows);
			if (duplicate_key) {
				set_status('Повторяется ключ ресурса: ' + duplicate_key + '.', true);
				return;
			}

			vscode.postMessage({ type: 'save', rows });
		}

		function render() {
			const search = filter.value.trim().toLocaleLowerCase();
			const visible_rows = state.rows.filter(row => matches_filter(row, search));
			rows_container.replaceChildren(...visible_rows.map(row => create_row(row)));
			empty.hidden = visible_rows.length > 0;
			count.textContent = visible_rows.length + '/' + state.rows.length;
		}

		function create_row(row) {
			const tr = document.createElement('tr');
			tr.appendChild(create_key_cell(row));
			tr.appendChild(create_value_cell(row, 'default_value', !row.exists_in_default));
			tr.appendChild(create_value_cell(row, 'russian_value', !row.exists_in_russian));
			return tr;
		}

		function create_key_cell(row) {
			const td = document.createElement('td');
			if (row.is_new) {
				const input = document.createElement('input');
				input.value = row.key;
				input.dataset.field = 'key';
				input.placeholder = 'ResourceKey';
				input.addEventListener('input', () => {
					row.key = input.value;
					mark_dirty();
				});
				td.appendChild(input);
				return td;
			}

			const key = document.createElement('span');
			key.className = 'key-text';
			key.textContent = row.key;
			td.appendChild(key);
			return td;
		}

		function create_value_cell(row, field, missing) {
			const td = document.createElement('td');
			const textarea = document.createElement('textarea');
			textarea.value = row[field] || '';
			textarea.spellcheck = true;
			textarea.addEventListener('input', () => {
				row[field] = textarea.value;
				mark_dirty();
			});
			td.appendChild(textarea);

			if (missing) {
				const mark = document.createElement('span');
				mark.className = 'missing';
				mark.textContent = 'нет ключа в файле, будет добавлен при сохранении';
				td.appendChild(mark);
			}

			return td;
		}

		function matches_filter(row, search) {
			if (!search) {
				return true;
			}

			return [row.key, row.default_value, row.russian_value]
				.some(value => String(value || '').toLocaleLowerCase().includes(search));
		}

		function mark_dirty() {
			state.dirty = true;
			set_status('Есть несохраненные изменения.', false);
		}

		function set_status(text, is_error) {
			status.textContent = text || '';
			status.classList.toggle('error', Boolean(is_error));
		}

		function find_duplicate_key(rows) {
			const keys = new Set();
			for (const row of rows) {
				if (keys.has(row.key)) {
					return row.key;
				}

				keys.add(row.key);
			}

			return undefined;
		}
	</script>
</body>
</html>`;
}

function get_nonce(): string {
	let text = '';
	const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
	for (let index = 0; index < 32; index++) {
		text += possible.charAt(Math.floor(Math.random() * possible.length));
	}

	return text;
}

function escape_html(value: string): string {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}
