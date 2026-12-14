import React from 'react';
import { VentesModule } from '../modules/VentesModule';
import { Product, Sale, StockLevel, UserProfile } from '../types';

interface VentesPageProps {
  profile: UserProfile;
  products: Product[];
  stocks: StockLevel[];
  sales: Sale[];
  loading: boolean;
}

export const VentesPage: React.FC<VentesPageProps> = (props) => {
  return <VentesModule {...props} />;
};
