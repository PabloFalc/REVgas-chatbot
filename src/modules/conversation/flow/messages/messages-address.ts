import type { Address } from 'src/modules/address/contracts/address.types';
import { addressFull } from './message-format';

export const addressMessages = {
  chooseAddress: 'Para onde vai o gás?',
  viewAddresses: 'Ver endereços',
  otherAddress: 'Outro endereço',
  addressOption: (n: number) => `Endereço ${n}`,
  askNewAddress: 'Qual o endereço de entrega? Mande o CEP ou o endereço completo.',
  cepNotFound: 'Não achei esse CEP. Pode mandar de novo ou me passar o endereço completo?',
  cepLookupUnavailable:
    'Não consegui consultar o CEP agora. Me manda o endereço por extenso, com rua, número e bairro?',
  askStreet: 'Qual é a rua?',
  askNumber: 'Qual é o número? Se não tiver, mande S/N.',
  askNumberAfterUnit: (unit: string) =>
    `Anotei "${unit}" como complemento. Qual é o número do prédio na rua? Se não tiver, mande S/N.`,
  askNeighborhood: 'Qual é o bairro?',
  didNotUnderstandAddress: 'Não consegui entender. Me manda o CEP?',
  confirmAddress: (address: Address) => `É esse o endereço?\n${addressFull(address)}`,
  addressOk: 'Está certo',
  addressRetype: 'Corrigir',
};
