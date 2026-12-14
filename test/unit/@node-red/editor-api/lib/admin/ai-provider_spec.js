const assert = require("assert/strict");
const http = require("http");
const callProvider = require("nr-test-utils").require("@node-red/editor-api/lib/admin/ai-provider");

const messages = [{ role: "user", content: "Hello" }];

async function withServer(handler, run) {
    const server = http.createServer(handler);
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
        await run({ apiKey: "test-key", baseUrl: "http://127.0.0.1:" + server.address().port });
    } finally {
        await new Promise((resolve) => {
            server.close(resolve);
            server.closeAllConnections();
        });
    }
}

describe("api/admin/ai-provider", function () {
    it("uses the selected protocol when a full endpoint was pasted for the Base URL", async function () {
        let requestPath;
        await withServer((req, res) => {
            req.resume();
            requestPath = req.url;
            res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Hello" }] }, finishReason: "STOP" }] }));
        }, async (cfg) => {
            const reply = await callProvider({
                ...cfg,
                provider: "gemini",
                model: "test-model",
                baseUrl: cfg.baseUrl + "/proxy/v1beta/models/previous-model:streamGenerateContent?alt=sse"
            }, messages);
            assert.equal(reply.content, "Hello");
            assert.equal(requestPath, "/proxy/v1beta/models/test-model:generateContent");
        });
    });

    it("preserves HTTP errors from the configured provider", async function () {
        await withServer((req, res) => {
            req.resume();
            res.writeHead(429, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Rate limited" } }));
        }, async (cfg) => {
            await assert.rejects(callProvider(cfg, messages, { stream: true }), {
                message: "provider returned 429: Rate limited", status: 429
            });
        });
    });

    it("rejects malformed streamed tool arguments even when the provider reports completion", async function () {
        await withServer((req, res) => {
            req.resume();
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            const chunk = { choices: [{
                delta: { tool_calls: [{ index: 0, id: "call_a", function: { name: "get_current_flow", arguments: "{" } }] },
                finish_reason: "tool_calls"
            }] };
            res.end("data: " + JSON.stringify(chunk) + "\n\ndata: [DONE]\n\n");
        }, async (cfg) => {
            await assert.rejects(callProvider(cfg, messages, { stream: true }), /invalid tool arguments/);
        });
    });

    it("closes the upstream connection when streaming is cancelled", async function () {
        let closeUpstream;
        const closed = new Promise((resolve) => { closeUpstream = resolve; });
        const controller = new AbortController();
        await withServer((req, res) => {
            req.resume();
            res.once("close", closeUpstream);
            res.writeHead(200, { "Content-Type": "text/event-stream" });
            res.write('data: {"choices":[{"delta":{"content":"beginning"}}]}\n\n');
        }, async (cfg) => {
            await assert.rejects(callProvider(cfg, messages, {
                stream: true, signal: controller.signal, onDelta: () => controller.abort()
            }));
            assert(controller.signal.aborted);
            await closed;
        });
    });
});
