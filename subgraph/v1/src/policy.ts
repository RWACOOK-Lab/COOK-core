import { Value } from "@graphprotocol/graph-ts";
import { QuotePolicyChanged } from "../generated/Policy/CookV1Policy";
import { ledgerEvent, protocol } from "./common";

export function handlePolicyChanged(e: QuotePolicyChanged): void {
  const state = protocol();
  state.policy = e.address;
  state.quoteSigner = e.params.signer;
  state.policyVersion = e.params.policyVersion;
  state.save();
  const event = ledgerEvent(e, "QuotePolicyChanged");
  event.account = e.params.signer;
  event.nonce = e.params.policyVersion;
  // GND 0.45 unsets nullable Int fields when the generated setter receives zero.
  event.set("reason", Value.fromI32(e.params.rotated ? 1 : 0));
  event.save();
}
