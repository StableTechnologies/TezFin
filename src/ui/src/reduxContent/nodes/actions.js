import {
    Comptroller
} from 'tezoslendingplatformjs';
import { GET_COMPTROLLER, GET_PROTOCOL_ADDRESSES, GET_TEZOS_NODE } from './types';
import { getAddresses } from '../../components/Constants';
import { getNetworkConfig } from '../../networkConfig';

const config = getNetworkConfig();

const addresses = getAddresses();

export const granadanetAction = () => async (dispatch) => {
    dispatch({ type: GET_PROTOCOL_ADDRESSES, payload: addresses });
};

export const tezosNodeAction = () => async (dispatch) => {
    dispatch({ type: GET_TEZOS_NODE, payload: { server: config.infra.tezosNode } });
};

export const comptrollerAction = (protocolAddresses, server) => async (dispatch) => {
    if (server && protocolAddresses) {
        const comptroller = await Comptroller.GetStorage(protocolAddresses.comptroller, protocolAddresses, server);
        dispatch({ type: GET_COMPTROLLER, payload: comptroller });
    }
};
