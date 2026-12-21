import { expect, test } from "bun:test"
import { DialogModel } from "../../src/component/dialog-model"
import { model, renderLocal, session } from "../fixture/local"
import { directory, json } from "../fixture/tui-client"

const external = { ...model("free"), providerID: "opencode", name: "Public Model" }
const custom = { ...model("custom"), providerID: "ollama", name: "Custom Model" }
const gateway = { ...model("company"), name: "Gateway Model" }

for (const enabled of [false, true]) {
  test(`only lists gateway models with new designs ${enabled}`, async () => {
    await using setup = await renderLocal({
      config: { experimental: { "new-designs": enabled } },
      models: [external, custom, gateway],
      preferences: {
        recent: [{ providerID: custom.providerID, modelID: custom.id }],
        favorite: [{ providerID: external.providerID, modelID: external.id }],
      },
    })
    setup.dialog.replace(() => <DialogModel />)
    await setup.renderOnce()
    const frame = setup.captureCharFrame()
    expect(frame).toContain(gateway.name)
    expect(frame).not.toContain(external.name)
    expect(frame).not.toContain(custom.name)
    expect(frame).not.toContain("Connect provider")
    expect(setup.local.model.current()).toEqual({ providerID: "valimart", modelID: gateway.id })
  })
}

test("shows the gateway sign-in action when only public models exist", async () => {
  await using setup = await renderLocal({ models: [external] })
  setup.dialog.replace(() => <DialogModel />)
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain("/valimart")
  expect(setup.captureCharFrame()).not.toContain(external.name)
  expect(setup.local.model.current()).toBeUndefined()
})

test("uses the catalog of the current session location", async () => {
  const project = `${directory}/session`
  await using setup = await renderLocal({
    fetch: (url) => {
      const location = { directory: url.searchParams.get("location[directory]") ?? directory }
      if (url.pathname === "/api/model") {
        return json({ location, data: location.directory === project ? [gateway, external] : [external] })
      }
    },
  })
  setup.location.set({ directory: project })
  await setup.data.location.sync({ directory: project })
  setup.dialog.replace(() => <DialogModel />)
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain(gateway.name)
  expect(setup.captureCharFrame()).not.toContain(external.name)
})

test("does not reuse the external provider saved on a session", async () => {
  const old = { providerID: custom.providerID, id: custom.id }
  await using setup = await renderLocal({ models: [custom, gateway], sessions: [session("ses_old", old)] })
  await setup.data.session.sync("ses_old")
  setup.route.navigate({ type: "session", sessionID: "ses_old" })
  expect(setup.local.model.current()).toEqual({ providerID: "valimart", modelID: gateway.id })
  expect(setup.data.session.get("ses_old")?.model).toEqual(old)
})

test("keeps gateway favorites and filters other providers from search", async () => {
  await using setup = await renderLocal({
    models: [custom, gateway, model("beta")],
    preferences: { favorite: [{ providerID: gateway.providerID, modelID: gateway.id }] },
  })
  setup.dialog.replace(() => <DialogModel />)
  await setup.renderOnce()
  expect(setup.captureCharFrame()).toContain(gateway.name)
  await setup.mockInput.typeText("model")
  await setup.renderOnce()
  const frame = setup.captureCharFrame()
  expect(frame).toContain(gateway.name)
  expect(frame).not.toContain(custom.name)
  expect(frame).not.toContain("beta")
})
