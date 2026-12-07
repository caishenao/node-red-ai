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
const xlsx = require("xlsx");
const NR_TEST_UTILS = require("nr-test-utils");
const parser = NR_TEST_UTILS.require("@node-red/editor-api/lib/admin/doc-parser");

describe("api/admin/doc-parser", function () {
    it("extracts text from a workbook using the Excel parser dependency", async function () {
        const workbook = xlsx.utils.book_new();
        xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([["Sensor", "Value"], ["temperature", 24]]), "Readings");
        const file = xlsx.write(workbook, { type: "buffer", bookType: "xlsx" });
        const result = await parser.parseDocument(file, "readings.xlsx");
        assert.equal(result.name, "readings.xlsx");
        assert.equal(result.size, file.length);
        assert.equal(result.content, "--- Sheet: Readings ---\nSensor,Value\ntemperature,24");
    });

    it("rejects unsupported binary attachments", async function () {
        await assert.rejects(parser.parseDocument(Buffer.from([0, 1, 2]), "unknown.bin"), { statusCode: 400 });
    });
});
