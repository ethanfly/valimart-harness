import { expect, test } from "bun:test"
import { TextareaRenderable } from "@opentui/core"
import { createAppFixture } from "./fixture/app"
import { json } from "./fixture/tui-client"

const directory = "/tmp/opencode/packages/tui"
const location = {
  directory,
  project: { id: "project", directory: "/tmp/opencode", canonical: "/tmp/opencode" },
}

// The session's model is gone from the catalog, as a gateway's discovered models are after signing out.
async function launch(provider: { id: string; name: string; experimental?: { identity: string } }) {
  const prompts: string[] = []
  const session = {
    id: "ses_signed_out",
    title: "Signed out",
    projectID: "project",
    location: { directory },
    agent: "build",
    model: { providerID: provider.id, id: "chat" },
    cost: 0,
    tokens: { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } },
    time: { created: 1, updated: 2 },
  }
  const setup = await createAppFixture({
    config: { animations: false },
    args: { sessionID: session.id },
    fetch: async (url, request) => {
      if (url.pathname === "/api/agent")
        return json({ location, data: [{ id: "build", mode: "primary", hidden: false, permissions: [] }] })
      if (url.pathname === "/api/provider") return json({ location, data: [provider] })
      if (url.pathname === "/api/model") return json({ location, data: [] })
      if (url.pathname === `/api/session/${session.id}`) return json({ data: session })
      if (url.pathname === `/api/session/${session.id}/prompt` && request.method === "POST") {
        prompts.push(session.id)
        return json({ data: {} })
      }
      if (/^\/api\/session\/[^/]+\/(message|inbox|permission)$/.test(url.pathname))
        return json({ data: [], cursor: {} })
      return undefined
    },
  })
  return { setup, prompts }
}

test.each([
  { id: "litellm", name: "LiteLLM", experimental: { identity: "acme" } },
  { id: "demo", name: "Demo" },
  { id: "valimart", name: "Valimart" },
])("preserves the draft and requests a company model when $name is unavailable", async (provider) => {
  const run = await launch(provider)
  await using setup = run.setup

  await setup.ready
  await setup.waitForFrame(
    (frame) => frame.includes("Select model") && setup.renderer.currentFocusedRenderable instanceof TextareaRenderable,
  )
  await setup.mockInput.typeText("hello")
  setup.mockInput.pressEnter()
  await setup.waitForFrame((frame) => frame.includes("/valimart"))
  expect(setup.captureCharFrame()).toContain("hello")
  expect(setup.captureCharFrame()).not.toContain("/connect")
  expect(run.prompts).toEqual([])
})
