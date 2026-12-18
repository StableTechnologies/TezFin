import { getContract } from './toolkit';
import { AssetType } from './enum';
import { Network } from './types';
import bigInt from 'big-integer';

const alias = {
    [AssetType.OXTZ]: AssetType.XTZ,
    [AssetType.WTZ]: AssetType.XTZ,
    [AssetType.STXTZ]: AssetType.XTZ
}

export namespace PriceFeed {

    /**
     * Get the asset pair price from the TezFin oracle.
     * Uses the on-chain view `getPrice` which returns pair(timestamp, nat).
     */
    export async function GetPrice(
        asset: AssetType,
        oracle: string,
        level: number,
        server: string,
        network?: Network,
    ): Promise<bigInt.BigInteger> {
        if (Object.prototype.hasOwnProperty.call(alias, asset)) {
            asset = alias[asset];
        }

        const contract = await getContract(server, oracle);

        // Previewnet fallback: on-chain views fail (tezlink_error), read directly from storage big_map
        if (network === Network.Previewnet) {
            const storage: any = await contract.storage();
            const entry = await storage.overrides.get(`${asset}-USD`);
            // entry is pair(timestamp, nat) — second element is the price
            return bigInt(entry['1'].toString());
        }

        // Other networks use the validated on-chain view.
        const result = await contract.contractViews
            .getPrice(`${asset}-USD`)
            .executeView({ viewCaller: oracle });
        // result is pair(timestamp, nat) — second element is the price
        return bigInt(result['1'].toString());
    }

    /**
     * Mirrors Comptroller.updateAssetPricesWithView: bounds and max-change are checked against the
     * Comptroller's last stored price, so a quote that the transaction would reject is never shown as usable.
     */
    export async function GetValidatedPrice(
        asset: AssetType,
        oracle: string,
        comptroller: string,
        cToken: string,
        market: { price: bigInt.BigInteger; priceExp?: bigInt.BigInteger; priceTimestamp?: string },
        server: string,
    ): Promise<bigInt.BigInteger> {
        if (!market.priceExp || market.priceExp.isZero() || market.priceTimestamp === undefined) {
            throw new Error('Comptroller market price state is unavailable');
        }
        const contract = await getContract(server, oracle);
        const result = await contract.contractViews
            .getValidatedPrice({
                comptroller, cToken, requestedAsset: `${asset}-USD`,
                previousPrice: market.price.divide(market.priceExp).toString(),
                previousTimestamp: market.priceTimestamp,
            })
            .executeView({ viewCaller: oracle });
        return bigInt(result['1'].toString());
    }
}
