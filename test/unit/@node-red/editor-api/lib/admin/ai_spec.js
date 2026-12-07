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
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const sinon = require("sinon");
const request = require("supertest");

const NR_TEST_UTILS = require("nr-test-utils");
const adminApi = NR_TEST_UTILS.require("@node-red/editor-api/lib/admin");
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
