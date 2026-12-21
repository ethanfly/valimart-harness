const ui = require("@opencode/ui")
const machine = require("./machine")

// 不同主机上的同名路径是不同的项目。只在 Windows 路径上忽略大小写。
function directoryKey(directory) {
    if (/^(?:[a-z]:[\\/]|\\\\)/i.test(directory)) return directory.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase()
    return directory.replace(/\/+$/, "") || "/"
}

function addProject(picker, serverKey, directory, name) {
    if (typeof directory !== "string" || !directory.trim()) return
    const server = picker.servers.find((item) => item.key === serverKey)
    if (!server) return
    const key = JSON.stringify([serverKey, directoryKey(directory)])
    const known = picker.projects.get(key)
    if (known) {
        if (name) known.name = name
        return
    }
    picker.projects.set(key, {
        serverKey,
        serverName: server.name,
        directory,
        name: name || directory.split(/[\\/]/).filter(Boolean).pop() || directory,
        current: serverKey === picker.server && directoryKey(directory) === directoryKey(picker.directory),
        index: picker.projects.size,
    })
}

module.exports = function install(ctx, env, { Server, Dialog, Layout, Toast }) {
    const { state, actions, I18n, changed } = env
    const Servers = ctx.GetService("Servers")
    const query = ctx.CreateEditor("")
    const t = (name, args) => I18n.T(`tasks.project.${name}`, args || {})
    let active = null

    function dismiss() {
        active = null
        query.SetText("")
    }

    actions.cancelTaskDraft = () => {
        if (!active) return
        dismiss()
        Dialog.Close()
    }

    function open(picker, project) {
        // 文件夹选择是异步的，关闭弹窗、切换身份或重复点击后，旧回调不能写入新会话。
        if (active !== picker) return
        const detail = state.remotes.taskDetail
        const online = Servers.List().some((server) => server.key === project.serverKey && server.state === "ready")
        actions.cancelTaskDraft()
        if (!online || !machine.signedIn(state.status) || detail !== picker.detail || Servers.Current() !== picker.server) {
            Toast.Error(t("unavailable"))
            return
        }
        Layout.OpenDraft({ serverKey: project.serverKey, directory: project.directory, prompt: machine.taskPrompt(detail.data, I18n) })
    }

    async function browse(picker) {
        if (active !== picker || picker.browsing) return
        picker.browsing = true
        changed.Fire()
        try {
            const directory = await ctx.GetService("Workspace").PickDirectoryAsync({ title: t("title") })
            if (directory) open(picker, { serverKey: picker.local.key, directory })
        } catch {
            if (active === picker) Toast.Error(t("unavailable"))
        } finally {
            picker.browsing = false
            if (active === picker) changed.Fire()
        }
    }

    actions.startTask = async (id) => {
        const detail = state.remotes.taskDetail
        if (active || id !== state.selectedTaskId || detail.status !== "ready" || machine.integer(detail.data?.id) !== id) return
        const servers = Servers.List().filter((item) => item.state === "ready")
        const server = Servers.Current()
        if (!servers.some((item) => item.key === server)) return Toast.Error(t("unavailable"))
        const picker = {
            id, detail, servers, server,
            directory: ctx.GetService("Composer").Directory(),
            local: servers.find((item) => item.isLocal),
            projects: new Map(),
            loading: true,
        }
        active = picker
        addProject(picker, server, picker.directory)
        for (const session of ctx.GetService("Sessions").List({ server: "*" })) {
            if (!session.parentId) addProject(picker, session.serverId, session.directory)
        }
        changed.Fire()
        Dialog.Open("task-project", {})
        try {
            const result = await Server.RequestAsync("GET", "/api/project", null, { server })
            if (active !== picker) return
            const projects = result.json?.data ?? result.json
            if (!result.ok || !Array.isArray(projects)) picker.partial = true
            else for (const project of projects) addProject(picker, server, project.canonical || project.worktree, project.name)
        } catch {
            picker.partial = true
        } finally {
            picker.loading = false
            if (active === picker) changed.Fire()
        }
    }

    function render(picker) {
        if (!picker) return null
        const filter = query.Text().trim().toLowerCase()
        const rows = []
        for (const item of picker.projects.values()) {
            const path = picker.servers.length > 1 ? `${item.serverName}  ·  ${item.directory}` : item.directory
            if (filter && !`${item.name} ${path}`.toLowerCase().includes(filter)) continue
            // 同名项目常常共享很长的父路径，保留末尾目录以便区分，悬停可查看全路径。
            const parts = item.directory.split(/[\\/]/)
            const shortPath = parts.length > 3 ? `…${item.directory.includes("\\") ? "\\" : "/"}${parts.slice(-2).join(item.directory.includes("\\") ? "\\" : "/")}` : item.directory
            const subtitle = picker.servers.length > 1 ? `${item.serverName}  ·  ${shortPath}` : shortPath
            rows.push(ui.row({
                key: `task-project-${item.index}`, w: "full", align: "center", gap: 10, px: 10, py: 9, radius: 8,
                role: "button", label: item.name, help: path, hover: "surface-hover",
                onPress: () => open(picker, item),
            }, [
                ui.icon("folder", { size: 17, color: "icon-weak" }),
                ui.col({ grow: 1, minW: 0, gap: 2 }, [
                    ui.text(item.name, { size: 13, weight: "semibold", lineHeight: 19, color: "text-strong", truncate: true, w: "full" }),
                    ui.text(subtitle, { size: 12, lineHeight: 17, color: "text-weak", truncate: true, w: "full" }),
                ]),
                ...(item.current ? [ui.text(t("current"), { size: 11, color: "text-weak" })] : []),
                ui.icon("chevron-right", { size: 14, color: "icon-weak" }),
            ]))
        }
        if (picker.loading) rows.push(ui.loader({ size: 16 }))
        if (picker.partial || !rows.length) {
            rows.push(ui.text(t(picker.partial ? "partial" : filter ? "noMatch" : "empty"), { size: 13, color: "text-weak", pad: 12, wrap: true }))
        }
        return ui.col({ key: "task-project-dialog", w: "full", gap: 0 }, [
            ui.dialogHeader({ title: t("title"), description: t("description", { id: String(picker.id) }), closeLabel: I18n.T("action.close") }),
            ui.col({ w: "full", px: 16, pb: 8 }, [
                ui.field({ key: "task-project-search", editor: query, w: "full", icon: "magnifying-glass", placeholder: t("search"), clearable: !!query.Text() }),
            ]),
            ui.col({ key: "task-project-list", w: "full", h: Math.min(300, Math.max(64, rows.length * 60)), shrink: true, px: 8, scrollY: true, gap: 4 }, rows),
            ui.row({ w: "full", px: 16, py: 14, align: "center", gap: 8, wrap: true }, [
                ...(picker.local ? [ui.button({ key: "task-project-browse", text: t("browse"), icon: "folder", disabled: !!picker.browsing, onPress: () => browse(picker) })] : []),
                ui.spacer(),
                ui.button({ key: "task-project-cancel", text: I18n.T("action.cancel"), variant: "ghost", onPress: actions.cancelTaskDraft }),
            ]),
        ])
    }

    query.Changed.Connect(() => changed.Fire())
    ctx.Disposing.Connect(() => { active = null })
    ctx.AddDialog({
        id: "task-project", title: t("title"), size: "normal",
        render: (view) => view.Memo("task-project-dialog", env.version(query), () => render(active)),
        onDismiss: dismiss,
    })
}
