import { TezosNodeWriter } from 'conseiljs';

// Conseil 5 estimates every prefix separately with an obsolete block limit.
// Simulate the complete group once, including approvals and their revocation.
export async function estimateGroup(rpc, group) {
    const base = rpc + '/chains/main/blocks/head';
    const read = async (suffix) => {
        const response = await fetch(base + suffix);
        if (!response.ok) throw new Error('Could not read the current network limits.');
        return response.json();
    };
    const [limits, branch] = await Promise.all([read('/context/constants'), read('/hash')]);
    const gasCap = Math.min(Number(limits.hard_gas_limit_per_operation),
        Math.floor(Number(limits.hard_gas_limit_per_block) / group.length));
    const storageCap = Number(limits.hard_storage_limit_per_operation);
    if (!Number.isSafeInteger(gasCap) || !Number.isSafeInteger(storageCap) || gasCap <= 0 || storageCap <= 0) {
        throw new Error('Invalid network limits.');
    }
    const simulation = await TezosNodeWriter.dryRunOperation(rpc, 'main', group.map((op) => ({
        ...op, gas_limit: String(gasCap), storage_limit: String(storageCap), fee: '0',
    })));
    if (simulation.contents?.length !== group.length) throw new Error('Incomplete simulation.');
    let totalGas = 0;
    const estimated = group.map((op, i) => {
        const metadata = simulation.contents[i].metadata;
        const results = [metadata.operation_result, ...(metadata.internal_operation_results || []).map((x) => x.result)];
        if (!results.every((r) => r?.status === 'applied')) throw new Error('Operation simulation failed.');
        const gas = results.reduce((sum, r) => sum + Math.ceil(Number(r.consumed_milligas || 0) / 1000), 0);
        const storage = results.reduce((sum, r) => sum + Math.max(0, Number(r.paid_storage_size_diff || 0))
            + (r.allocated_destination_contract ? 257 : 0), 0);
        if (!Number.isSafeInteger(gas) || gas <= 0 || gas > gasCap || !Number.isSafeInteger(storage)
            || storage > storageCap) throw new Error('Invalid simulation costs.');
        const paddedGas = Math.min(gasCap, gas + 1000);
        totalGas += paddedGas;
        return { ...op, gas_limit: String(paddedGas), storage_limit: String(Math.min(storageCap, storage + 20)), fee: '0' };
    });
    // The signature adds 64 bytes. Leave room for the encoded fee itself.
    const bytes = TezosNodeWriter.forgeOperations(branch, estimated).length / 2 + 64;
    estimated[0].fee = String(100 + Math.ceil(totalGas / 10) + bytes + 16);
    return estimated;
}
