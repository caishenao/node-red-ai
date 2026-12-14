/**
 * Copyright JS Foundation and other contributors, http://js.foundation
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 * http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 **/


const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const sinon = require("sinon");
const request = require("supertest");

const NR_TEST_UTILS = require("nr-test-utils");
const adminApi = NR_TEST_UTILS.require("@node-red/editor-api/lib/admin");
const ai = NR_TEST_UTILS.require("@node-red/editor-api/lib/admin/ai");
const auth = NR_TEST_UTILS.require("@node-red/editor-api/lib/auth");

describe("api/admin/ai", function () {
    const tempRoot = fs.realpathSync(os.tmpdir());
    let userDir;
    let app;

    before(function () {
        userDir = fs.mkdtempSync(path.join(tempRoot, "node-red-ai-test-"));
        const needsPermission = sinon.stub(auth, "needsPermission").callsFake(scope => (req, res, next) => {
            res.set("X-Test-Permission", scope);
            next();
        });
        try {
            app = express();
            app.use(express.json(), adminApi.init({ userDir }, {}));
        } finally {
            needsPermission.restore();
        }
    });

    after(function () {
        if (userDir) {
            assert.equal(path.dirname(fs.realpathSync(userDir)), tempRoot);
            fs.rmSync(userDir, { recursive: true, force: true });
        }
    });

    it("saves and clears AI configuration without returning the API key", async function () {
        await request(app).post("/ai/config").send({ provider: "openai", model: "test-model", apiKey: "unit-test-key" })
            .expect("X-Test-Permission", "settings.write").expect(200);
        const { body } = await request(app).get("/ai/config").expect("X-Test-Permission", "settings.read").expect(200);
        assert.equal(body.model, "test-model");
        assert.equal(body.hasApiKey, true);
        assert.equal(body.apiKeyHint, "****-key");
        assert.equal(body.apiKey, undefined);

        const cleared = await request(app).delete("/ai/config").expect("X-Test-Permission", "settings.write").expect(200);
        assert.equal(cleared.body.hasApiKey, false);
    });

    it("serves the bundled AI skill on a fresh user directory", async function () {
        const { body } = await request(app).get("/ai/skills").expect("X-Test-Permission", "settings.read").expect(200);
        assert.ok(body.skills.some(skill => skill.builtinName === "superpower"));
    });

    it("accepts a multipart attachment through the AI admin route", async function () {
        const text = "Node-RED AI attachment\n";
        await request(app).post("/ai/upload").attach("file", Buffer.from(text), "flow.txt")
            .expect("X-Test-Permission", "settings.read").expect(200, {
                name: "flow.txt",
                size: Buffer.byteLength(text),
                content: text
            });
    });
});

const greeting = "你好 🙂";
const prompt = { role: "user", content: "Find an inject node" };
const name = "get_node_info";
const args = { nodeType: "inject" };

function event(data, type) {
    return (type ? "event: " + type + "\r\n" : "") + "data: " + JSON.stringify(data) + "\r\n\r\n";
}

function chatChunk(delta, finishReason = null) {
    return { choices: [{ index: 0, delta, finish_reason: finishReason }] };
}

function addresses(server) {
    return "http://127.0.0.1:" + server.address().port;
}

function listen(server) {
    return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server) {
    return new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
    });
}

async function readFrames(response, onFrame) {
    assert.match(response.headers.get("content-type"), /^text\/event-stream/);
    const decoder = new TextDecoder();
    const frames = [];
    let buffer = "";
    for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        const messages = buffer.split("\n\n");
        buffer = messages.pop();
        for (const message of messages) {
            const [line, data] = message.split("\n");
            const frame = { event: line.slice(7), data: JSON.parse(data.slice(6)) };
            frames.push(frame);
            onFrame?.(frame);
        }
    }
    return frames;
}

const responsesCall = {
    type: "function_call", id: "fc_item", call_id: "call_responses", status: "completed", name, arguments: JSON.stringify(args)
};
const responsesMessage = { type: "message", role: "assistant", content: [{ type: "output_text", text: greeting }] };
const reasoning = { type: "reasoning", id: "rs_item", encrypted_content: "opaque-reasoning", summary: [] };
const geminiCall = { functionCall: { id: "gemini-tool", name, args }, thoughtSignature: "opaque-signature" };
const geminiSecondCall = { functionCall: { name: "get_current_flow", args: {} } };

const providers = [
    {
        provider: "openai", version: "v1", route: "chat/completions", auth: "authorization", credential: "Bearer test-key",
        first: event(chatChunk({ content: greeting })),
        rest: event(chatChunk({ tool_calls: [{ index: 0, id: "call_chat", function: { name, arguments: '{"node' } }] })) +
            event(chatChunk({ tool_calls: [{ index: 0, function: { arguments: 'Type":"inject"}' } }] })) +
            event(chatChunk({}, "tool_calls")) + event({ choices: [], usage: { total_tokens: 7 } }) + "data: [DONE]\n\n",
        final: { choices: [{ message: { content: "Finished" } }] },
        verifyReplay(payload, calls) {
            const [assistant, tool] = payload.messages.slice(-2);
            assert.equal(assistant.tool_calls[0].function.arguments, JSON.stringify(args));
            assert.equal(tool.tool_call_id, calls[0].id);
        }
    },
    {
        provider: "openai-responses", version: "v1", route: "responses", auth: "authorization", credential: "Bearer test-key",
        first: event({ delta: greeting }, "response.output_text.delta"),
        rest: event({ type: "response.function_call_arguments.delta", delta: '{"node' }) +
            event({ type: "response.function_call_arguments.delta", delta: 'Type":"inject"}' }) +
            event({
                type: "response.completed", response: { status: "completed", output: [reasoning, responsesMessage, responsesCall] }
            }),
        final: { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Finished" }] }] },
        verifyReplay(payload) {
            assert.equal(payload.store, false);
            assert(payload.include.includes("reasoning.encrypted_content"));
            assert.deepEqual(payload.input.slice(-4), [
                reasoning, responsesMessage, responsesCall, { type: "function_call_output", call_id: "call_responses", output: '{"ok":true}' }
            ]);
        }
    },
    {
        provider: "anthropic", version: "v1", route: "messages", auth: "x-api-key", credential: "test-key",
        first: event({ index: 0, content_block: { type: "text", text: greeting } }, "content_block_start"),
        rest: event({ index: 0 }, "content_block_stop") +
            event({ index: 1, content_block: { type: "tool_use", id: "toolu_claude", name, input: {} } }, "content_block_start") +
            event({ index: 1, delta: { type: "input_json_delta", partial_json: '{"node' } }, "content_block_delta") +
            event({ index: 1, delta: { type: "input_json_delta", partial_json: 'Type":"inject"}' } }, "content_block_delta") +
            event({ index: 1 }, "content_block_stop") +
            event({ delta: { stop_reason: "tool_use" } }, "message_delta") + event({}, "message_stop"),
        final: { content: [{ type: "text", text: "Finished" }], stop_reason: "end_turn" },
        verifyReplay(payload, calls) {
            const [assistant, user] = payload.messages.slice(-2);
            assert.equal(assistant.content[1].type, "tool_use");
            assert.deepEqual(assistant.content[1].input, args);
            assert.equal(user.content[0].tool_use_id, calls[0].id);
        }
    },
    {
        provider: "gemini", version: "v1beta", route: "models/test-model:streamGenerateContent?alt=sse",
        auth: "x-goog-api-key", credential: "test-key",
        first: event({ candidates: [{ content: { parts: [{ text: "Hidden", thought: true }, { text: greeting }] } }] }),
        rest: event({ candidates: [{ content: { parts: [geminiCall, geminiSecondCall] } }] }) +
            event({ candidates: [{ finishReason: "STOP" }], usageMetadata: { totalTokenCount: 7 } }),
        final: { candidates: [{ content: { parts: [{ text: "Finished" }] }, finishReason: "STOP" }] },
        verifyReplay(payload) {
            const [assistant, user] = payload.contents.slice(-2);
            assert.deepEqual(assistant.parts.slice(-2), [geminiCall, geminiSecondCall]);
            assert.deepEqual(user.parts, [
                { functionResponse: { id: "gemini-tool", name, response: { ok: true } } },
                { functionResponse: { name: "get_current_flow", response: { ok: true } } }
            ]);
        }
    }
];

describe("api/admin/ai streaming and connection testing", function () {
    let userDir;
    let admin;
    let upstream;
    let requests;
    let respond;
    let release;
    let upstreamOrigin;
    let adminOrigin;

    function post(route, body) {
        return fetch(adminOrigin + "/ai/" + route, {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
        });
    }

    before(async function () {
        const app = express();
        app.use(express.json());
        app.get("/ai/config", ai.getConfig);
        app.post("/ai/config", ai.postConfig);
        app.post("/ai/config/test", ai.testConfig);
        app.post("/ai/agent", ai.agent);
        app.post("/ai/chat", ai.chat);
        admin = http.createServer(app);
        upstream = http.createServer(async (req, res) => {
            let raw = "";
            for await (const chunk of req.setEncoding("utf8")) {
                raw += chunk;
            }
            const received = { route: req.url, headers: req.headers, body: JSON.parse(raw) };
            requests.push(received);
            respond(res, requests.length);
        });
        await Promise.all([listen(admin), listen(upstream)]);
        upstreamOrigin = addresses(upstream);
        adminOrigin = addresses(admin);
    });

    after(async function () {
        await Promise.all([close(admin), close(upstream)]);
    });

    beforeEach(function () {
        userDir = fs.mkdtempSync(path.join(os.tmpdir(), "node-red-ai-test-"));
        ai.init({ userDir });
        requests = [];
        release = undefined;
    });

    afterEach(function () {
        release?.();
        fs.rmSync(userDir, { recursive: true, force: true });
    });

    for (const protocol of providers) {
        it("streams " + protocol.provider + " text before completion and replays its tool results", async function () {
            await post("config", {
                provider: protocol.provider,
                model: "test-model",
                baseUrl: upstreamOrigin + "/gateway/" + protocol.version + "/",
                apiKey: "test-key"
            });
            respond = (res, index) => {
                if (index === 1) {
                    res.setHeader("Content-Type", "text/event-stream");
                    const bytes = Buffer.from(protocol.first);
                    const split = bytes.indexOf(Buffer.from("🙂")) + 1;
                    res.write(bytes.subarray(0, split));
                    setImmediate(() => res.write(bytes.subarray(split)));
                    release = () => {
                        res.end(protocol.rest);
                        release = undefined;
                    };
                } else {
                    // Some compatible gateways send a complete JSON reply to a streaming request.
                    res.setHeader("Content-Type", "application/json");
                    res.end(JSON.stringify(protocol.final));
                }
            };

            const frames = await readFrames(await post("agent", { messages: [prompt], stream: true }), (frame) => {
                if (frame.event === "delta") { release(); }
            });
            assert.deepEqual(frames.map((frame) => frame.event), ["delta", "done"]);
            assert.deepEqual(frames[0].data, { text: greeting });
            const completed = frames[1].data;
            const calls = completed.toolCalls;
            assert.equal(calls[0].name, name);
            assert.deepEqual(calls[0].arguments, args);
            assert.equal(calls.length, protocol.provider === "gemini" ? 2 : 1);
            assert.equal(requests[0].route, "/gateway/" + protocol.version + "/" + protocol.route);
            assert.equal(requests[0].headers[protocol.auth], protocol.credential);

            const followUp = await readFrames(await post("agent", {
                stream: true,
                messages: [
                    prompt, { role: "assistant", ...completed },
                    ...calls.map((call) => ({ role: "tool", toolCallId: call.id, content: '{"ok":true}' }))
                ]
            }));
            assert.deepEqual(followUp.map((frame) => frame.event), ["done"]);
            assert.equal(followUp[0].data.content, "Finished");
            protocol.verifyReplay(requests[1].body, calls);
        });
    }

    it("loads pre-stream settings and preserves the legacy JSON chat endpoint", async function () {
        fs.writeFileSync(path.join(userDir, "ai-config.json"), '{"provider":"openai","model":"existing"}');
        const before = await (await fetch(adminOrigin + "/ai/config")).json();
        assert.equal(before.stream, true);
        const saved = await (await post("config", { stream: false, apiKey: "test-key", baseUrl: upstreamOrigin })).json();
        assert.equal(saved.stream, false);
        assert.equal(saved.model, "existing");
        assert.equal(saved.hasApiKey, true);
        assert.equal(saved.apiKey, undefined);
        ai.init({ userDir });
        assert.equal((await (await fetch(adminOrigin + "/ai/config")).json()).stream, false);

        respond = (res) => res.end(JSON.stringify({ choices: [{ message: { content: "Hello" } }] }));
        const reply = await post("chat", { messages: [prompt] });
        assert.deepEqual(await reply.json(), { content: "Hello", usage: null });
        assert.equal(requests[0].route, "/v1/chat/completions");
        assert.equal(requests[0].body.stream, false);
    });

    it("tests unsaved service settings with the saved key and reports streamed text", async function () {
        const saved = await (await post("config", {
            provider: "openai", baseUrl: upstreamOrigin + "/saved", model: "saved-model", stream: false, apiKey: "test-key"
        })).json();
        const configPath = path.join(userDir, "ai-config.json");
        const savedFile = fs.readFileSync(configPath, "utf8");
        respond = (res) => {
            res.setHeader("Content-Type", "text/event-stream");
            res.end(event({ type: "response.output_text.delta", delta: greeting }) + event({
                type: "response.completed", response: { status: "completed", output: [responsesMessage] }
            }));
        };

        const response = await post("config/test", {
            provider: "openai-responses", baseUrl: " " + upstreamOrigin + "/draft ", model: " draft-model ", stream: true
        });
        assert.equal(response.status, 200);
        const result = await response.json();
        assert.equal(result.streamed, true);
        assert(result.elapsedMs >= 0);
        assert.equal(requests[0].route, "/draft/v1/responses");
        assert.equal(requests[0].headers.authorization, "Bearer test-key");
        assert.equal(requests[0].body.model, "draft-model");
        assert.equal(requests[0].body.stream, true);
        assert.equal(requests[0].body.tools, undefined);
        assert.deepEqual(await (await fetch(adminOrigin + "/ai/config")).json(), saved);
        assert.equal(fs.readFileSync(configPath, "utf8"), savedFile);
    });

    it("uses a draft key and distinguishes a buffered reply from streamed text", async function () {
        respond = (res) => res.end(JSON.stringify({ choices: [{ message: { content: "OK" } }] }));
        for (const stream of [true, false]) {
            const response = await post("config/test", { baseUrl: upstreamOrigin, apiKey: "draft-key", stream });
            assert.equal(response.status, 200);
            assert.equal((await response.json()).streamed, false);
            assert.equal(requests.at(-1).headers.authorization, "Bearer draft-key");
            assert.equal(requests.at(-1).body.stream, stream);
        }
        assert.equal((await (await fetch(adminOrigin + "/ai/config")).json()).hasApiKey, false);
        assert.equal(fs.existsSync(path.join(userDir, "ai-config.json")), false);
    });

    it("reports test errors without returning a credential", async function () {
        const missingKey = await post("config/test", { baseUrl: upstreamOrigin });
        assert.equal(missingKey.status, 400);
        assert.equal(requests.length, 0);
        const draft = { baseUrl: upstreamOrigin, apiKey: "draft-key" };
        const unsupported = await post("config/test", { ...draft, provider: "unrecognized" });
        assert.equal(unsupported.status, 400);
        assert.equal(requests.length, 0);

        respond = (res) => {
            res.writeHead(401, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ error: { message: "Rejected draft-key" } }));
        };
        const rejected = await post("config/test", draft);
        assert.equal(rejected.status, 401);
        assert.deepEqual(await rejected.json(), { error: "provider returned 401: Rejected [redacted]" });

        respond = (res) => res.end(JSON.stringify({ choices: [{ message: { content: "  " } }] }));
        const empty = await post("config/test", draft);
        assert.equal(empty.status, 502);
        assert.deepEqual(await empty.json(), { error: "The AI service returned no text" });
    });

    it("reports a truncated tool stream without emitting a completed turn", async function () {
        await post("config", { baseUrl: upstreamOrigin, apiKey: "test-key" });
        respond = (res) => {
            res.setHeader("Content-Type", "text/event-stream");
            res.end(event(chatChunk({ content: greeting })) +
                event(chatChunk({ tool_calls: [{ index: 0, id: "call_chat", function: { name, arguments: '{"node' } }] })));
        };
        const frames = await readFrames(await post("agent", { messages: [prompt], stream: true }));
        assert.deepEqual(frames.map((frame) => frame.event), ["delta", "error"]);
        assert.match(frames[1].data.error, /ended before completion/);
    });

    it("forwards upstream stream errors after the text already received", async function () {
        await post("config", { provider: "anthropic", baseUrl: upstreamOrigin, apiKey: "test-key" });
        respond = (res) => {
            res.setHeader("Content-Type", "text/event-stream");
            res.end(event({ index: 0, content_block: { type: "text", text: greeting } }, "content_block_start") +
                event({ type: "error", error: { message: "temporarily overloaded" } }, "error"));
        };
        const frames = await readFrames(await post("chat", { messages: [prompt], stream: true }));
        assert.deepEqual(frames.map((frame) => frame.event), ["delta", "error"]);
        assert.equal(frames[1].data.error, "temporarily overloaded");
    });
});
