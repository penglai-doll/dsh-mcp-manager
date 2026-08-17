// dsh-mcp-manager — Client half (hand-written web plugin bundle).
//
// The module table format mirrors a tsdown client bundle: a factory registered
// via window.__ModuleLoader__.load; the factory returns the plugin exports
// surface (apply). The only module dependency is react, a platform seed word.
// It registers a "MCP 管理" tab in the Web Plugins settings section and calls
// the host half's same-origin JSON API under /mcp-manager/*.
window.__ModuleLoader__.load({
	id: "dsh-mcp-manager",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");

		function el(type, props, ...children) {
			return React.createElement(type, props, ...children);
		}

		function errText(e) {
			if (e == null) return "unknown error";
			if (typeof e === "object" && e.message != null) return String(e.message);
			return String(e);
		}

		// Same-origin JSON API to this package's host half.
		async function api(path, body) {
			const res = await fetch("/mcp-manager" + path, body === undefined
				? { method: "GET" }
				: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
			const text = await res.text();
			let data = null;
			try { data = text ? JSON.parse(text) : null; } catch { data = null; }
			if (!res.ok) {
				throw new Error((data && data.error) || "HTTP " + res.status);
			}
			return data;
		}

		// ---- inline style constants (theme CSS variables where sensible) ------

		const S = {
			root: { display: "flex", flexDirection: "column", gap: 14 },
			head: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
			title: { fontSize: 14, fontWeight: 600, marginRight: "auto" },
			meta: { fontSize: 12, color: "var(--color-text-secondary, #888)", wordBreak: "break-all" },
			card: { border: "1px solid var(--color-border, #e5e5e5)", borderRadius: 8, padding: 12, display: "flex", flexDirection: "column", gap: 8 },
			cardTitle: { fontSize: 13, fontWeight: 600 },
			row: { display: "flex", flexWrap: "wrap", gap: 8, alignItems: "flex-end" },
			label: { display: "flex", flexDirection: "column", gap: 4, fontSize: 12, color: "var(--color-text-secondary, #888)", minWidth: 160, flex: "1 1 160px" },
			input: { padding: "6px 8px", border: "1px solid var(--color-border, #ccc)", borderRadius: 6, fontSize: 13, background: "var(--color-bg, transparent)", color: "var(--color-text, inherit)" },
			btn: { padding: "5px 10px", border: "1px solid var(--color-border, #ccc)", borderRadius: 6, background: "transparent", fontSize: 12, cursor: "pointer", color: "var(--color-text, inherit)" },
			btnPrimary: { padding: "5px 10px", border: "1px solid #2563eb", borderRadius: 6, background: "#2563eb", fontSize: 12, cursor: "pointer", color: "#fff" },
			btnDanger: { padding: "5px 10px", border: "1px solid #dc2626", borderRadius: 6, background: "transparent", fontSize: 12, cursor: "pointer", color: "#dc2626" },
			btnEnable: { padding: "5px 10px", border: "1px solid #16a34a", borderRadius: 6, background: "transparent", fontSize: 12, cursor: "pointer", color: "#16a34a" },
			item: { border: "1px solid var(--color-border, #e5e5e5)", borderRadius: 8, padding: 10, display: "flex", flexDirection: "column", gap: 6 },
			itemHead: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" },
			idText: { fontWeight: 600, fontSize: 13 },
			itemActions: { marginLeft: "auto", display: "flex", gap: 6 },
			badge: { fontSize: 11, padding: "2px 6px", borderRadius: 10, border: "1px solid #ccc" },
			badgeStdio: { color: "#7c3aed", borderColor: "#7c3aed" },
			badgeHttp: { color: "#0d9488", borderColor: "#0d9488" },
			badgeBroken: { color: "#dc2626", borderColor: "#dc2626" },
			path: { fontSize: 11, color: "var(--color-text-secondary, #888)", wordBreak: "break-all", fontFamily: "monospace" },
			textArea: { width: "100%", minHeight: 140, fontFamily: "monospace", fontSize: 12, padding: 8, border: "1px solid var(--color-border, #ccc)", borderRadius: 6, boxSizing: "border-box", background: "var(--color-bg-subtle, rgba(0,0,0,.03))", color: "var(--color-text, inherit)" },
			textAreaSmall: { width: "100%", minHeight: 60, fontFamily: "monospace", fontSize: 12, padding: 8, border: "1px solid var(--color-border, #ccc)", borderRadius: 6, boxSizing: "border-box", background: "var(--color-bg-subtle, rgba(0,0,0,.03))", color: "var(--color-text, inherit)" },
			error: { color: "#dc2626", fontSize: 12 },
			note: { fontSize: 12, color: "var(--color-text-secondary, #888)" },
			notice: { fontSize: 12, padding: "8px 10px", borderRadius: 6, border: "1px solid #d97706", color: "#b45309", background: "rgba(217,119,6,.08)" },
			noticeOk: { fontSize: 12, padding: "8px 10px", borderRadius: 6, border: "1px solid #16a34a", color: "#15803d", background: "rgba(22,163,74,.08)" },
			toolsBox: { display: "flex", flexDirection: "column", gap: 2, padding: "6px 8px", background: "var(--color-bg-subtle, rgba(0,0,0,.03))", borderRadius: 6 },
			toolLine: { fontSize: 11, fontFamily: "monospace", wordBreak: "break-all" },
			statusDot: { fontSize: 10 },
			dotActive: { color: "#16a34a" },
			dotFailed: { color: "#dc2626" },
			dotOff: { color: "#9ca3af" },
			dotWait: { color: "#d97706" },
			disabledBtn: { opacity: 0.45, cursor: "not-allowed" },
			checkRow: { display: "flex", alignItems: "center", gap: 6, fontSize: 12 },
		};

		function parseLines(text) {
			return String(text || "").split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
		}

		function parsePairs(text) {
			const out = {};
			for (const line of parseLines(text)) {
				const idx = line.indexOf("=");
				if (idx <= 0) continue;
				const k = line.slice(0, idx).trim();
				if (!/^[A-Za-z0-9_.-]+$/.test(k)) continue;
				out[k] = line.slice(idx + 1).trim();
			}
			return out;
		}

		function pairsToText(obj) {
			const out = [];
			for (const k of Object.keys(obj || {})) out.push(k + "=" + obj[k]);
			return out.join("\n");
		}

		function emptyForm() {
			return {
				id: "",
				transport: "stdio",
				serverName: "",
				command: "",
				argsText: "",
				envText: "",
				cwd: "",
				url: "",
				headersText: "",
				toolCallTimeoutMs: "60000",
				failOnStartupError: false,
				reconnectEnabled: true,
				initialDelayMs: "500",
				maxDelayMs: "30000",
				maxAttempts: "10",
			};
		}

		function rowToFormText(row) {
			return {
				id: row.id,
				transport: row.transport === "streamable-http" ? "streamable-http" : "stdio",
				serverName: row.serverName || "",
				command: row.command || "",
				argsText: (row.args || []).join("\n"),
				envText: pairsToText(row.env),
				cwd: row.cwd || "",
				url: row.url || "",
				headersText: pairsToText(row.headers),
				toolCallTimeoutMs: String(row.toolCallTimeoutMs ?? 60000),
				failOnStartupError: !!row.failOnStartupError,
				reconnectEnabled: row.reconnect ? row.reconnect.enabled !== false : true,
				initialDelayMs: String(row.reconnect ? row.reconnect.initialDelayMs : 500),
				maxDelayMs: String(row.reconnect ? row.reconnect.maxDelayMs : 30000),
				maxAttempts: String(row.reconnect ? row.reconnect.maxAttempts : 10),
			};
		}

		function buildPayload(form) {
			return {
				id: form.id,
				form: {
					transport: form.transport,
					serverName: form.serverName,
					command: form.command,
					args: parseLines(form.argsText),
					env: parsePairs(form.envText),
					cwd: form.cwd,
					url: form.url,
					headers: parsePairs(form.headersText),
					toolCallTimeoutMs: Number(form.toolCallTimeoutMs),
					failOnStartupError: !!form.failOnStartupError,
					reconnect: {
						enabled: !!form.reconnectEnabled,
						initialDelayMs: Number(form.initialDelayMs),
						maxDelayMs: Number(form.maxDelayMs),
						maxAttempts: Number(form.maxAttempts),
					},
				},
			};
		}

		function phaseInfo(entry) {
			if (!entry) return { dot: S.dotWait, text: "待重启生效", cls: "wait" };
			if (!entry.enabled) return { dot: S.dotOff, text: "已禁用", cls: "off" };
			switch (entry.phase) {
				case "active": return { dot: S.dotActive, text: "运行中", cls: "active" };
				case "failed": return { dot: S.dotFailed, text: "加载失败", cls: "failed" };
				case "pending": return { dot: S.dotWait, text: "等待依赖", cls: "wait" };
				case "loading": return { dot: S.dotWait, text: "加载中", cls: "wait" };
				case "unloading": return { dot: S.dotWait, text: "卸载中", cls: "wait" };
				default: return { dot: S.dotWait, text: "未生效（待重启）", cls: "wait" };
			}
		}

		function ManagerView() {
			const [meta, setMeta] = React.useState(null);
			const [rows, setRows] = React.useState(null);
			const [status, setStatus] = React.useState(null);
			const [error, setError] = React.useState(null);
			const [busy, setBusy] = React.useState(false);
			const [editingId, setEditingId] = React.useState(null); // null = adding
			const [form, setForm] = React.useState(emptyForm());
			const [formMsg, setFormMsg] = React.useState(null);
			const [saving, setSaving] = React.useState(false);
			const [confirmDel, setConfirmDel] = React.useState(null);
			const [busyRow, setBusyRow] = React.useState(null);
			const [expandedTools, setExpandedTools] = React.useState(null);
			const [rawView, setRawView] = React.useState(false);
			const [rawText, setRawText] = React.useState("");

			async function refresh() {
				setBusy(true);
				setError(null);
				try {
					const [m, r, st] = await Promise.all([
						api("/meta"),
						api("/rows"),
						api("/status"),
					]);
					setMeta(m);
					setRows(r.ok ? r.rows : []);
					setStatus(st);
					if (!r.ok && r.error) setError(r.error);
					if (!m.ok && m.error) setError(m.error);
				} catch (e) {
					setError(errText(e));
				} finally {
					setBusy(false);
				}
			}

			React.useEffect(() => { refresh(); }, []);

			function setF(field, value) {
				setForm((f) => ({ ...f, [field]: value }));
			}

			function startAdd() {
				setEditingId(null);
				setForm(emptyForm());
				setFormMsg(null);
			}

			function startEdit(row) {
				setEditingId(row.id);
				setForm(rowToFormText(row));
				setFormMsg(null);
			}

			function cancelEdit() {
				setEditingId(null);
				setForm(emptyForm());
				setFormMsg(null);
			}

			async function doSave() {
				setFormMsg(null);
				if (!form.id) { setFormMsg("请填写行 id"); return; }
				setSaving(true);
				try {
					const r = await api("/upsert", buildPayload(form));
					if (!r.ok) { setFormMsg(r.error || "保存失败"); return; }
					setRows(r.rows);
					setEditingId(null);
					setForm(emptyForm());
					await refresh();
				} catch (e) {
					setFormMsg(errText(e));
				} finally {
					setSaving(false);
				}
			}

			async function doRemove(id) {
				if (confirmDel !== id) { setConfirmDel(id); return; }
				setConfirmDel(null);
				setBusyRow(id);
				try {
					const r = await api("/remove", { id });
					if (!r.ok) { setError(r.error || "删除失败"); return; }
					setRows(r.rows);
					await refresh();
				} catch (e) {
					setError(errText(e));
				} finally {
					setBusyRow(null);
				}
			}

			async function doToggle(row, enabled) {
				setBusyRow(row.id);
				try {
					const r = await api("/set-enabled", { id: row.id, enabled });
					if (!r.ok) { setError(r.error || "操作失败"); return; }
					setRows(r.rows);
				} catch (e) {
					setError(errText(e));
				} finally {
					setBusyRow(null);
				}
			}

			async function doShowRaw() {
				if (rawView) { setRawView(false); return; }
				setRawView(true);
				setRawText("");
				try {
					const r = await api("/raw");
					setRawText(r.ok ? r.text : r.error || "读取失败");
				} catch (e) {
					setRawText(errText(e));
				}
			}

			const list = rows || [];
			const isEditing = editingId !== null;

			return el("div", { style: S.root },
				el("div", { style: S.head },
					el("span", { style: S.title }, "MCP 管理"),
					el("button", { style: S.btn, onClick: refresh, disabled: busy }, busy ? "刷新中…" : "刷新"),
				),
				meta && meta.patchPath
					? el("div", { style: S.path }, "配置：" + meta.patchPath + (meta.profile ? "（profile: " + meta.profile + "）" : ""))
					: null,
				error ? el("div", { style: S.error }, error) : null,
				meta && meta.hmrActive
					? el("div", { style: S.noticeOk }, "HMR 已启用：配置改动会热加载，无需重启。")
					: el("div", { style: S.notice }, "改动会写入 cordis.patch.yml 并留一份 .bak 备份；本部署未启用 HMR，重启 dsh web 后生效。"),

				el("div", { style: S.card },
					el("div", { style: S.cardTitle }, isEditing ? "编辑 MCP 行：" + editingId : "新增 MCP 服务器"),
					el("div", { style: S.row },
						el("label", { style: S.label }, "行 id（建议 mcp- 前缀）",
							el("input", { style: S.input, value: form.id, disabled: isEditing, placeholder: "mcp-github", onChange: (e) => setF("id", e.target.value) }),
						),
						el("label", { style: S.label }, "serverName（工具命名空间）",
							el("input", { style: S.input, value: form.serverName, placeholder: "github", onChange: (e) => setF("serverName", e.target.value) }),
						),
						el("label", { style: S.label }, "transport",
							el("select", { style: S.input, value: form.transport, onChange: (e) => setF("transport", e.target.value) },
								el("option", { value: "stdio" }, "stdio（本地子进程）"),
								el("option", { value: "streamable-http" }, "streamable-http（远程）"),
							),
						),
					),
					form.transport === "stdio"
						? el("div", null,
								el("div", { style: S.row },
									el("label", { style: S.label }, "command",
										el("input", { style: S.input, value: form.command, placeholder: "npx", onChange: (e) => setF("command", e.target.value) }),
									),
									el("label", { style: S.label }, "cwd（可选）",
										el("input", { style: S.input, value: form.cwd, placeholder: "C:\\path\\to\\workdir", onChange: (e) => setF("cwd", e.target.value) }),
									),
								),
								el("div", { style: S.row },
									el("label", { style: S.label }, "args（每行一个）",
										el("textarea", { style: S.textAreaSmall, value: form.argsText, placeholder: "-y\n@modelcontextprotocol/server-github", onChange: (e) => setF("argsText", e.target.value) }),
									),
									el("label", { style: S.label }, "env（KEY=VALUE 每行；值可用 process.env.X 引用）",
										el("textarea", { style: S.textAreaSmall, value: form.envText, placeholder: "GITHUB_TOKEN=process.env.GITHUB_TOKEN", onChange: (e) => setF("envText", e.target.value) }),
									),
								),
							)
						: el("div", { style: S.row },
								el("label", { style: S.label }, "url",
									el("input", { style: S.input, value: form.url, placeholder: "http://localhost:3000/mcp", onChange: (e) => setF("url", e.target.value) }),
								),
								el("label", { style: S.label }, "headers（KEY=VALUE 每行，可选）",
									el("textarea", { style: S.textAreaSmall, value: form.headersText, placeholder: "Authorization=Bearer xxx", onChange: (e) => setF("headersText", e.target.value) }),
								),
							),
					el("div", { style: S.row },
						el("label", { style: S.label }, "toolCallTimeoutMs",
							el("input", { style: S.input, value: form.toolCallTimeoutMs, onChange: (e) => setF("toolCallTimeoutMs", e.target.value) }),
						),
						el("label", { style: { ...S.checkRow, paddingTop: 8 } },
							el("input", { type: "checkbox", checked: form.failOnStartupError, onChange: (e) => setF("failOnStartupError", e.target.checked) }),
							"failOnStartupError（连不上就报错）",
						),
					),
					el("div", { style: S.row },
						el("label", { style: { ...S.checkRow, paddingTop: 8 } },
							el("input", { type: "checkbox", checked: form.reconnectEnabled, onChange: (e) => setF("reconnectEnabled", e.target.checked) }),
							"自动重连",
						),
						el("label", { style: S.label }, "initialDelayMs",
							el("input", { style: S.input, value: form.initialDelayMs, onChange: (e) => setF("initialDelayMs", e.target.value) }),
						),
						el("label", { style: S.label }, "maxDelayMs",
							el("input", { style: S.input, value: form.maxDelayMs, onChange: (e) => setF("maxDelayMs", e.target.value) }),
						),
						el("label", { style: S.label }, "maxAttempts",
							el("input", { style: S.input, value: form.maxAttempts, onChange: (e) => setF("maxAttempts", e.target.value) }),
						),
					),
					formMsg ? el("div", { style: S.error }, formMsg) : null,
					el("div", { style: S.row },
						el("button", { style: { ...S.btnPrimary, ...(saving ? S.disabledBtn : {}) }, onClick: doSave, disabled: saving }, saving ? "保存中…" : "保存到 cordis.patch.yml"),
						isEditing ? el("button", { style: S.btn, onClick: cancelEdit }, "取消编辑") : null,
					),
				),

				el("div", { style: S.card },
					el("div", { style: S.head },
						el("span", { style: S.cardTitle }, "已接入的 MCP 服务器（" + list.length + "）"),
						el("button", { style: S.btn, onClick: startAdd }, "新增"),
						el("button", { style: S.btn, onClick: doShowRaw }, rawView ? "收起原文" : "查看 cordis.patch.yml"),
					),
					rawView ? el("textarea", { style: S.textArea, readOnly: true, value: rawText }) : null,
					list.length === 0
						? el("div", { style: S.note }, "还没有 MCP 行。点「新增」接入第一个服务器；工具将以 mcp__<serverName>__<工具名> 的形式出现在模型工具列表。")
						: list.map((row) => {
								const entry = status && status.entries ? status.entries[row.id] : undefined;
								const pinfo = phaseInfo(entry);
								const toolsList = (status && status.tools && status.tools[row.serverName]) || [];
								const isExpanded = expandedTools === row.id;
								const isBusy = busyRow === row.id;
								return el("div", { key: row.id, style: S.item },
									el("div", { style: S.itemHead },
										el("span", { style: { ...S.statusDot, ...pinfo.dot } }, "●"),
										el("span", { style: S.idText }, row.id),
										el("span", { style: S.meta }, "serverName: " + (row.serverName || "—")),
										row.transport === "stdio"
											? el("span", { style: { ...S.badge, ...S.badgeStdio } }, "stdio")
											: row.transport === "streamable-http"
												? el("span", { style: { ...S.badge, ...S.badgeHttp } }, "streamable-http")
												: el("span", { style: { ...S.badge, ...S.badgeBroken } }, "未识别"),
										row.disabled || row.dynamicDisabled ? el("span", { style: S.badge }, "配置禁用") : null,
										el("span", { style: S.meta }, pinfo.text + " · 工具 " + toolsList.length),
										el("span", { style: S.itemActions },
											el("button", { style: S.btn, onClick: () => startEdit(row) }, "编辑"),
											row.disabled || row.dynamicDisabled
												? el("button", { style: { ...S.btnEnable, ...(isBusy ? S.disabledBtn : {}) }, disabled: isBusy, onClick: () => doToggle(row, true) }, isBusy ? "…" : "启用")
												: el("button", { style: { ...S.btnDanger, ...(isBusy ? S.disabledBtn : {}) }, disabled: isBusy, onClick: () => doToggle(row, false) }, isBusy ? "…" : "禁用"),
											el("button", { style: S.btnDanger, onClick: () => doRemove(row.id) }, confirmDel === row.id ? "确认删除？" : "删除"),
										),
									),
									row.transport === "stdio" && row.command
										? el("div", { style: S.path }, row.command + (row.args && row.args.length ? " " + row.args.join(" ") : ""))
										: row.transport === "streamable-http"
											? el("div", { style: S.path }, row.url || "")
											: null,
									toolsList.length > 0
										? el("div", { style: S.toolsBox },
												el("div", { style: S.note, cursor: "pointer", onClick: () => setExpandedTools(isExpanded ? null : row.id) }, (isExpanded ? "收起工具列表 ▲" : "展开工具列表 ▼")),
												isExpanded ? toolsList.map((t) => el("div", { key: t, style: S.toolLine }, t)) : null,
											)
										: null,
								);
							}),
				),
			);
		}

		function apply(ctx) {
			const slots = ctx.get("slots");
			if (slots === undefined) return;
			slots.inject("settings.plugins.tab", () => slots.register(
				{ name: "settings.plugins.tab", id: "mcp", order: 110, label: "MCP 管理" },
				() => el(ManagerView),
			));
		}

		exports.apply = apply;
		return module.exports;
	}
});
