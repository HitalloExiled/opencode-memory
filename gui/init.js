// Memory window half (Psychoscript): the side panel only. The legacy panel
// registered one side tab, a palette command (bind mod+shift+m) and a
// session-panel menu item through the shared registerSidePanel; the new
// contract mirrors that with AddCommand + AddPanel — the panel's own launcher
// (AddPanel, `launcher` defaults to true) is the + menu and New tab entry, so
// no session.panel menu item is registered (one would show the panel twice).
// No overlay, dialogs, pills, popovers or slots: the legacy memory had none.
//
// Static-title contributions (command, panel) are re-registered on locale
// change (withdraw + re-add, the official pattern).

const plugin = require("@opencode/plugin");

const { createRpc } = require("./rpc");
const { createMemoryBody } = require("./body");

module.exports = plugin.defineWindow((ctx) => {
    const { Sessions, Server, Layout, I18n } = ctx.services;

    const T = (key, args) => I18n.T(key, args);

    /* ---------- routed session bindings ---------- */

    function getPanelServer() {
        const routed = Sessions.Routed();
        return routed ? routed.serverId : null;
    }

    function getDirectory() {
        const routed = Sessions.Routed();
        return routed ? routed.directory ?? "" : "";
    }

    function getSessionId() {
        const routed = Sessions.Routed();
        return routed ? routed.id : undefined;
    }

    // The third argument is the request-location scope: without it the server
    // resolves the wrong project and session-scoped results come back empty.
    const panelApi = createRpc(Server, getPanelServer, getDirectory);

    const panelBody = createMemoryBody({
        ctx,
        api: panelApi,
        getServer: getPanelServer,
        getSessionId,
    });

    /* ---------- registration ---------- */

    let commandReg = null;
    let panelReg = null;

    function openPanel(sessionId) {
        Layout.OpenPanel("memory", sessionId ? { sessionId } : undefined);
    }

    function register() {
        if (commandReg != null) commandReg.Withdraw();
        if (panelReg != null) panelReg.Withdraw();
        commandReg = null;
        panelReg = null;

        commandReg = ctx.AddCommand({
            id: "open",
            title: T("command.open.title"),
            description: T("command.open.description"),
            bind: "mod+shift+m",
            group: "general",
            section: "general",
            requiresSession: true,
            run: () => {
                if (Sessions.Routed() == null) return;
                openPanel();
            },
        });

        // No session.panel menu item: the panel's own launcher (AddPanel,
        // `launcher` defaults to true) already lists it in the + menu and the
        // New tab view — a menu item alongside it shows the panel twice.
        panelReg = ctx.AddPanel({
            id: "memory",
            title: T("title"),
            description: T("panel.description"),
            icon: "brain",
            order: 40,
            tabTitle: () => T("title"),
            render: (view) => {
                // Safety net: the side region can come back without a signal
                // (strip restore), so hydrate and load when the tab shows and
                // is dirty.
                if (panelDirty && panelVisible()) {
                    panelDirty = false;
                    panelBody.hydrate();
                    void panelBody.load();
                }
                return panelBody.render(view);
            },
        });
    }

    register();
    I18n.Changed.Connect(() => {
        register();
    });

    /* ---------- load triggers ---------- */

    function panelVisible() {
        const state = Layout.PanelState("memory");
        return state === "visible" || state === "selected";
    }

    let panelDirty = true;

    Sessions.RoutedChanged.Connect(() => {
        panelDirty = true;
        if (panelVisible()) {
            // The panel remounts per session: restore that session's screen.
            panelBody.hydrate();
            void panelBody.load();
        }
    });

    Server.Connected.Connect(() => {
        panelDirty = true;
        if (panelVisible()) void panelBody.load();
    });

    // Load the panel if its tab survived the reload.
    task.spawn(() => {
        if (panelVisible()) void panelBody.load();
    });
});