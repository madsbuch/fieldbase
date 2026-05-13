import { Elysia, t } from "elysia";
import { getSetting, setSetting } from "../services/workspace-settings.service.ts";

export const workspaceSettingsRoutes = new Elysia({ prefix: "/api/workspace-settings" })
  .get(
    "/:key",
    async ({ params }) => ({ key: params.key, value: await getSetting(params.key) }),
    { params: t.Object({ key: t.String() }) }
  )
  .put(
    "/:key",
    async ({ params, body }) => {
      await setSetting(params.key, body.value);
      return { success: true };
    },
    { params: t.Object({ key: t.String() }), body: t.Object({ value: t.Unknown() }) }
  );
