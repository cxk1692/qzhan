// 2026-10-29: OrbitCard's getCardList sends the card balance as available_amount (seen on the live API:
// card_id, product_code, bin, card_type, card_number_masked, status, available_amount, …). Read as null,
// every order topped the card up by the full expected amount instead of the shortfall.
import { expect, test } from "bun:test";
import { parseCardList } from "../src/providers/orbitcard";

test("getCardList: balance from available_amount, last 4 from card_number_masked", () => {
  const cards = parseCardList({ total: 1, list: [{ card_id: 19325452, product_code: "x", bin: "52737560", card_type: "save", card_number_masked: "5273 75** **** 2270", status: "ACTIVE", available_amount: "19.65", min_retained_balance: "1" }] });
  expect(cards).toHaveLength(1);
  expect(cards[0]!.cardId).toBe(19325452);
  expect(cards[0]!.balance).toBe(19.65);
  expect(cards[0]!.last4).toBe("2270");
  expect(cards[0]!.status).toBe("ACTIVE");
});
