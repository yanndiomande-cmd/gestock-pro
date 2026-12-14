import React from 'react';
import { TransfertsModule } from '../modules/TransfertsModule';
import { LocationInfo, Product, StockLevel, Transfer, UserProfile } from '../types';

interface TransfertsPageProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  transfers: Transfer[];
  locations: LocationInfo[];
  loading: boolean;
}

export const TransfertsPage: React.FC<TransfertsPageProps> = (props) => {
  return <TransfertsModule {...props} />;
};
