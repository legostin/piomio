import { describe, expect, it } from "vitest";
import { ACTION_LABEL_RE, sameLabel } from "../src/action-words.ts";
import { computerErrorCode, isComputerMethod } from "../src/computer.ts";

describe("action words", () => {
  it("knows the names of controls that act, in English and Russian", () => {
    for (const s of ["Send", "Send Message", "Delete…", "Empty Trash", "Отправить", "Удалить", "Оплатить заказ", "Publish"]) expect(ACTION_LABEL_RE.test(s), s).toBe(true);
    for (const s of ["Save", "Open", "Sender name", "Cancel", "Сохранить", "Мои заказы", "Sign in"]) expect(ACTION_LABEL_RE.test(s), s).toBe(false);
  });

  it("tells whether an approved label still names the control", () => {
    expect(sameLabel(" send ", "Send")).toBe(true);
    expect(sameLabel("«Отправить»", "Отправить")).toBe(true);
    expect(sameLabel("Send", "Send Later")).toBe(false);
    expect(sameLabel("", "Delete")).toBe(false);
  });
});

describe("computer use contract", () => {
  it("names the app's methods and its refusal codes", () => {
    expect(isComputerMethod("apps.list")).toBe(true);
    expect(isComputerMethod("exec.run")).toBe(false);
    expect(computerErrorCode("person: the person is using Mail")).toBe("person");
    expect(computerErrorCode("permission:screen: Screen Recording is off")).toBe("permission:screen");
    expect(computerErrorCode("Something else")).toBeUndefined();
  });
});
