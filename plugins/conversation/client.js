window.__ModuleLoader__.load({
  id: "@research/conversation",
  factory: () => ({
    name: "research-conversation",
    inject: ["sessions", "uiWorkspace", "locale"],
    async apply(ctx) {
      if (ctx.locale.getLocale().active !== "en") ctx.locale.setLocale("en");
      document.documentElement.lang = "en";
      const session = new URL(window.location.href).searchParams.get("session");

      if (session === null) return;

      if (!/^session-[0-9a-f-]{36}$/.test(session)) throw new Error("Enter a valid comparison session ID.");
      await ctx.sessions.refresh();
      ctx.uiWorkspace.openSession(session);
    },
  }),
});
