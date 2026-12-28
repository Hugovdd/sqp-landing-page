import { describe, expect, it } from "vitest";

import { scrubError, scrubTool } from "./scrub";

const MAC =
  "/Users/jane doe/Library/Application Support/Adobe/CEP/extensions/com.sidequestplugins.altar.cep/assets";
const WIN =
  "C:\\Users\\José Ñ\\AppData\\Roaming\\Adobe\\CEP\\extensions\\com.sidequestplugins.altar.cep\\assets";

describe("scrubError", () => {
  it("keeps the type, the code and our own stack files", () => {
    const message =
      "ENOENT: no such file or directory, open '/Volumes/Rushes/Acme.srt'";
    expect(
      scrubError({
        name: "TypeError",
        message,
        stack: `TypeError: ${message}\n    at read (${MAC}/App-Bh5kVfpk.cjs:12:3456)\n    at async ${MAC}/index.es-a_b-cDd1.cjs:1:2`,
        action: "window.onerror",
      }),
    ).toEqual({
      name: "TypeError",
      message: "ENOENT App-Bh5kVfpk.cjs:12:3456",
      stack: "at App-Bh5kVfpk.cjs:12:3456\nat index.es-a_b-cDd1.cjs:1:2",
      action: "window.onerror",
    });
  });

  it("reads Windows and URL frames", () => {
    const stack = `Error: x\r\n    at a (${WIN}\\App-Bh5kVfpk.cjs:1:2)\r\n    at file:///C:/Users/j/CEP/extensions/AE%20Sheets/assets/main-M-_wpvgi.js:3:4`;
    expect(scrubError({ name: "Error", message: "x", stack }).stack).toBe(
      "at App-Bh5kVfpk.cjs:1:2\nat main-M-_wpvgi.js:3:4",
    );
  });

  it("accepts a stack its client already cleaned, but only without a message", () => {
    const stack = "at App-Bh5kVfpk.cjs:1:2\nat Main-Cw-_v0Ll.cjs:3:4";
    expect(
      scrubError({ name: "Error", code: "WEDGED", message: "", stack }),
    ).toEqual({
      name: "Error",
      message: "WEDGED App-Bh5kVfpk.cjs:1:2",
      stack,
      action: undefined,
    });
    expect(
      scrubError({ name: "Error", message: "boom", stack }).stack,
    ).toBeUndefined();
  });

  it.each([
    [
      "a frame outside the panel's folder",
      "    at run (/Volumes/Acme/Launch-Bh5kVfpk.js:1:2)",
    ],
    [
      "a file name with a space",
      `    at run (${MAC}/Acme Launch-Bh5kVfpk.js:1:2)`,
    ],
    [
      "a file name outside ASCII",
      `    at run (${MAC}/ÉLaunch-Bh5kVfpk.js:1:2)`,
    ],
    ["a file that is not a build chunk", `    at run (${MAC}/Launch.js:1:2)`],
    ["a line that is not a frame", `Caused by: ${MAC}/Launch-Bh5kVfpk.js:1:2`],
  ])("drops %s", (_what, line) => {
    expect(
      scrubError({ name: "Error", message: "m", stack: `Error: m\n${line}` })
        .stack,
    ).toBeUndefined();
  });

  it("does not read frames out of a message", () => {
    const message = `bad layer\n    at x (${MAC}/Launch-Bh5kVfpk.js:1:2)`;
    expect(
      scrubError({
        name: "Error",
        message,
        stack: `Error: ${message}\nCaused by: Error: ${message}`,
      }).stack,
    ).toBeUndefined();
    const long = message + "y".repeat(2000);
    expect(
      scrubError({
        name: "Error",
        message: long.slice(0, 2000),
        stack: `Error: ${long}`,
      }).stack,
    ).toBeUndefined();
  });

  it("stores only listed types, codes and action names", () => {
    expect(
      scrubError({
        name: "Acme Launch",
        code: "ACME_LAUNCH",
        message: "ACME_LAUNCH: x",
        action: "Acme/Launch",
      }),
    ).toEqual({
      name: "Error",
      message: "no code or stack",
      stack: undefined,
      action: undefined,
    });
    expect(scrubError({ name: "Error", message: "EACME: x" }).message).toBe(
      "no code or stack",
    );
  });

  it("groups by the action when there is no stack, and reads React's error number", () => {
    expect(
      scrubError({ name: "Error", message: "x", action: "duplicateComps" })
        .message,
    ).toBe("duplicateComps");
    expect(
      scrubError({
        name: "Error",
        message: "Minified React error #185; visit https://x",
      }).message,
    ).toBe("REACT_185");
    expect(
      scrubError({ name: "Error", code: "REACT_185", message: "" }).message,
    ).toBe("REACT_185");
  });
});

describe("scrubTool", () => {
  it("keeps only the kind of a Command widget run", () => {
    expect(scrubTool("catalog:preset:/AE/Presets/Fade.ffx")).toBe(
      "catalog:preset",
    );
    expect(scrubTool("catalog:preset:C:\\Presets\\Fade.ffx")).toBe(
      "catalog:preset",
    );
    expect(scrubTool("catalog:script:/AE/Scripts/Acme.jsx")).toBe(
      "catalog:script",
    );
    expect(scrubTool("catalog:effect:Pseudo/Acme Rig")).toBe("catalog:effect");
  });
  it("leaves every other tool id alone", () => {
    for (const id of [
      "pinning",
      "block:bake:base",
      "user:usr_0a1b2c3d4e5f6071:base",
      "insert:mcp:catalog:preset",
    ]) {
      expect(scrubTool(id)).toBe(id);
    }
  });
});
