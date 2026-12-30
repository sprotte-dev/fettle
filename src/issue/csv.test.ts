import { expect, test } from "vitest";
import { csvRows } from "./csv";

test("reads quoted cells with separators, line breaks and quotes", () => {
  expect(csvRows('Tea,Note\r\nAssam,"Strong, ""good""\nwith milk"\r\n')).toEqual([
    ["Tea", "Note"],
    ["Assam", 'Strong, "good"\nwith milk'],
  ]);
});

test("finds the separator in the first rows", () => {
  expect(csvRows('"Tea, green";Price\nSencha;8,90')).toEqual([
    ["Tea, green", "Price"],
    ["Sencha", "8,90"],
  ]);
  expect(csvRows("Tea\tPrice\nSencha\t8,90")[1]).toEqual(["Sencha", "8,90"]);
  expect(csvRows("Tea|Price")).toEqual([["Tea", "Price"]]);
  expect(csvRows("\nPrice, net, EUR;Tea\n8,90;Sencha")).toEqual([
    ["Price, net, EUR", "Tea"],
    ["8,90", "Sencha"],
  ]);
  expect(csvRows('Tea;"Price, EUR"\nAssam;8,90\nSencha;7,90')[1]).toEqual(["Assam", "8,90"]);
  expect(csvRows("Tea;Price;Note\nTotal")[0]).toEqual(["Tea", "Price", "Note"]);
});

test("takes a separator that is known", () => {
  expect(csvRows("City, Country\tPrice, EUR, net\n", 1, "\t")).toEqual([
    ["City, Country", "Price, EUR, net"],
  ]);
  expect(csvRows("sep=|\r\nTea,Milk|Price")).toEqual([["Tea,Milk", "Price"]]);
});

test("stops after the rows that are needed", () => {
  expect(csvRows("a\nb\n\nc\nd", 3)).toEqual([["a"], ["b"], ["c"]]);
});

test("survives files that are not quite right", () => {
  expect(csvRows("")).toEqual([]);
  expect(csvRows("Tea\n\n;\nMilk")).toEqual([["Tea"], [";"], ["Milk"]]);
  expect(csvRows('a,"b"c,d\n5" pot,,')).toEqual([
    ["a", "bc", "d"],
    ['5" pot', "", ""],
  ]);
  expect(csvRows('a,"never closed\nb')).toEqual([["a", "never closed\nb"]]);
  // As a regular expression, this is too much for WebKit.
  expect(csvRows(`"${'""'.repeat(2_000_000)}",b`)[0]).toEqual(['"'.repeat(2_000_000), "b"]);
});
