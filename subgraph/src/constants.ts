import { Address, BigDecimal, BigInt } from "@graphprotocol/graph-ts";

export const PROTOCOL_ID = "COOK";
export const ZERO_BI = BigInt.zero();
export const ONE_BI = BigInt.fromI32(1);
export const ZERO_BD = BigDecimal.zero();
export const ONE_BD = BigDecimal.fromString("1");
export const ZERO_ADDRESS = Address.zero();
export const DAY_SECONDS = 86400;
export const HOUR_SECONDS = 3600;
