/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { RGBA } from "@opentui/core"
import { testRender } from "@opentui/solid"
import type { Context } from "@opencode/plugin/tui/context"
import { createStore, produce } from "solid-js/store"
import { SidebarOnboarding } from "../../src/feature-plugins/sidebar/footer"

function context(options?: {
  dismissed?: boolean
  integrations?: Array<{ connections: unknown[] }>
  providers?: Array<{ id: string }>
  models?: Array<{ providerID: string; status: string }>
  dispatched?: string[]
}) {
  const color = RGBA.fromInts(200, 200, 200)
  const [onboarding, setOnboarding] = createStore({ dismissed: options?.dismissed ?? false })
  const location = { directory: "/workspace" }
  return {
    location,
    theme: {
      background: { raised: { high: color } },
      text: { base: color, muted: color },
    },
    storage: {
      store: () => [
        onboarding,
        (mutation: (draft: { dismissed: boolean }) => void) => {
          setOnboarding(produce(mutation))
          return Promise.resolve()
        },
      ],
    },
    keymap: {
      dispatch: (id: string) => options?.dispatched?.push(id),
    },
    ui: {
      format: { path: (value: string) => value },
    },
    data: {
      session: {
        get: () => ({ location }),
      },
      location: {
        integration: { list: () => options?.integrations },
        provider: { list: () => options?.providers ?? [] },
        model: { list: () => options?.models },
        vcs: { info: () => undefined },
      },
    },
  } as unknown as Context
}

async function render(input: Context, height = 22) {
  const app = await testRender(
    () => (
      <box width={38}>
        <SidebarOnboarding context={input} sessionID="session" />
      </box>
    ),
    { width: 38, height },
  )
  await app.renderOnce()
  return app
}

test("sidebar waits for the company model catalog before showing onboarding", async () => {
  const app = await render(context())

  try {
    expect(app.captureCharFrame()).not.toContain("Getting started")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar preserves the compact layout when the onboarding card cannot fit", async () => {
  const app = await render(context({ models: [] }), 21)

  try {
    expect(app.captureCharFrame()).not.toContain("Getting started")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar shows onboarding with an empty company catalog", async () => {
  const app = await render(context({ models: [] }))

  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("Getting started")
    expect(frame).toContain("Sign in or add a model")
    expect(frame).toContain("Model settings")
    expect(frame).toContain("/valimart")
    expect(frame).not.toContain("/connect")
  } finally {
    app.renderer.destroy()
  }
})

test("sidebar hides onboarding only for a company model or when dismissed", async () => {
  const connected = await render(context({ models: [], integrations: [{ connections: [{}] }] }))
  const configured = await render(
    context({
      integrations: [],
      providers: [{ id: "ollama" }],
      models: [{ providerID: "ollama", status: "active" }],
    }),
  )
  const ready = await render(context({ models: [{ providerID: "valimart", status: "active" }] }))
  const personal = await render(
    context({ models: [{ providerID: "valimart-custom-0123456789ABCDEFGHIJKLMNOP", status: "active" }] }),
  )
  const dismissed = await render(context({ models: [], dismissed: true }))

  try {
    expect(connected.captureCharFrame()).toContain("Getting started")
    expect(configured.captureCharFrame()).toContain("Getting started")
    expect(personal.captureCharFrame()).not.toContain("Getting started")
    expect(ready.captureCharFrame()).not.toContain("Getting started")
    expect(dismissed.captureCharFrame()).not.toContain("Getting started")
  } finally {
    connected.renderer.destroy()
    configured.renderer.destroy()
    ready.renderer.destroy()
    personal.renderer.destroy()
    dismissed.renderer.destroy()
  }
})

test("sidebar onboarding opens the company gateway and can be dismissed", async () => {
  const dispatched: string[] = []
  const app = await render(context({ models: [], dispatched }))

  try {
    const connect = app.renderer.root.findDescendantById("sidebar.footer.getting-started.connect")!
    await app.mockMouse.click(connect.x, connect.y)
    expect(dispatched).toEqual(["valimart.open"])

    const dismiss = app.renderer.root.findDescendantById("sidebar.footer.getting-started.dismiss")!
    await app.mockMouse.click(dismiss.x, dismiss.y)
    await app.renderOnce()
    expect(app.captureCharFrame()).not.toContain("Getting started")
  } finally {
    app.renderer.destroy()
  }
})
