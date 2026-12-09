import { useState, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import * as XLSX from 'xlsx';
import { 
  RefreshCw,
  FileDown, 
  Search, 
  ChevronDown, 
  Printer, 
  FileText,
  FileSpreadsheet,
  ExternalLink,
  X
} from 'lucide-react';
import { Button } from '../../../components/ui/Button';
import { Card } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { MobileEmptyState } from '../../../components/mobile/MobileEmptyState';
import { SaleDetailModal } from '../../../components/modals/SaleDetailModal';
import { authenticatedFetch } from '../../../lib/supabase/api';
import { getActiveExchangeRate, formatUSD, formatVES } from '../../../lib/currency';
import { getBusinessProfile } from '../../../lib/businessProfile';
import { createWorksheetWithBusinessHeader, getReportHeaderHtml, getReportFooterHtml } from '../../../lib/reportUtils';

interface SaleItemRecord {
  sku: string;
  name: string;
  quantity: number;
  unit_price_usd: number;
  total_usd: number;
}

interface SalePaymentRecord {
  method: string;
  amount_usd: number;
}

interface SaleRecord {
  id: string;
  doc_type: string;
  doc_number: string;
  display_number: string;
  created_at: string;
  total_usd: number;
  /** Tasa BCV con la que se registró el documento (histórica). */
  exchange_rate?: number;
  /** Total en bolívares tal como quedó grabado al emitir el documento. */
  total_ves?: number;
  /** Descuento aplicado: porcentaje escrito en caja y monto en USD. */
  discount_percent?: number;
  discount_usd?: number;
  /** Cargo adicional: monto en USD y motivo. */
  surcharge_usd?: number;
  surcharge_reason?: string;
  status: string;
  customer_name: string;
  customer_doc?: string;
  payment_method: string;
  items?: SaleItemRecord[];
  payments?: SalePaymentRecord[];
}

/**
 * Identidad de un producto dentro del reporte: se usa el SKU cuando existe
 * (los pedidos web traen «WEB» y los históricos «S/N», que no identifican);
 * en esos casos se agrupa por nombre.
 */
function saleItemKey(item: { sku?: string | null; name?: string | null }): string {
  const sku = String(item.sku || '').trim();
  const usableSku = sku && sku !== 'S/N' && sku !== 'WEB' ? sku : '';
  return usableSku || String(item.name || '').trim() || 'Producto sin nombre';
}

interface ProductSalesRow {
  sale: SaleRecord;
  quantity: number;
  unitPriceUsd: number;
  totalUsd: number;
  totalVes: number;
}

/** Escapa texto para incrustarlo en el HTML de impresión. */
function escapeReportHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export const SalesReportPage = () => {
  const navigate = useNavigate();
  const [period, setPeriod] = useState<'today' | 'week' | 'month' | 'all' | 'custom'>('month');
  const [startDate, setStartDate] = useState<string>('');
  const [endDate, setEndDate] = useState<string>('');
  const [docTypeFilter, setDocTypeFilter] = useState<string>('TODOS');
  const [reportView, setReportView] = useState<'VENTAS' | 'PRODUCTOS' | 'METODOS_PAGO'>('VENTAS');
  const [isLoading, setIsLoading] = useState(true);
  const [sales, setSales] = useState<SaleRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [exchangeRate, setExchangeRate] = useState(getActiveExchangeRate());
  // Producto elegido para ver su detalle (unidades, monto y ventas totalizadas).
  const [selectedProductKey, setSelectedProductKey] = useState<string | null>(null);

  // Tasa histórica de cada documento. Los reportes deben mostrar los bolívares
  // del momento de la venta, no reconvertir el histórico con la tasa de hoy.
  const rateFor = (record: SaleRecord): number => {
    const rate = Number(record.exchange_rate);
    return Number.isFinite(rate) && rate > 1 ? rate : exchangeRate;
  };
  const vesFor = (record: SaleRecord): number => {
    const stored = Number(record.total_ves);
    if (Number.isFinite(stored) && stored > 0) return stored;
    return (Number(record.total_usd) || 0) * rateFor(record);
  };
  
  // Modal state
  const [selectedMovementDetail, setSelectedMovementDetail] = useState<SaleRecord | null>(null);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState(false);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(event.target as Node)) {
        setIsExportMenuOpen(false);
      }
    };
    if (isExportMenuOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [isExportMenuOpen]);

  const fetchSalesReport = async () => {
    setIsLoading(true);
    try {
      // Todo se resuelve por el proxy del servidor: nunca consultas directas a Supabase.
      const reportRes = await authenticatedFetch('/api/sales/report');
      const report = reportRes.ok ? await reportRes.json() : null;

      const salesData: any[] = Array.isArray(report?.sales) ? report.sales : [];
      const customersData: any[] = Array.isArray(report?.customers) ? report.customers : [];
      const bankAccountsData: any[] = Array.isArray(report?.bankAccounts) ? report.bankAccounts : [];
      const paymentsData: any[] = Array.isArray(report?.payments) ? report.payments : [];
      const saleItemsData: any[] = Array.isArray(report?.saleItems) ? report.saleItems : [];

      // 1. Tasa de cambio vigente devuelta por el servidor
      const currentRate = Number(report?.rate) > 0 ? Number(report.rate) : getActiveExchangeRate();
      setExchangeRate(currentRate);

      // 2. Clientes registrados para mapeo por customer_id
      const customerMap = new Map(customersData.map((c: any) => [c.id, c]));

      // 3. Cuentas bancarias para mapeo por bank_account_id
      const bankMap = new Map(bankAccountsData.map((b: any) => [b.id, b]));

      // 4. Pagos registrados en tabla 'payments'
      const paymentsBySale = new Map<string, SalePaymentRecord[]>();
      paymentsData.forEach((p: any) => {
        if (!p.sale_id) return;
        const bank = p.bank_account_id ? bankMap.get(p.bank_account_id) : null;
        let methodName = p.method || 'Efectivo';
        if (bank && bank.bank_name && !methodName.toLowerCase().includes(bank.bank_name.toLowerCase())) {
          methodName = `${bank.bank_name} (${methodName})`;
        }
        const existing = paymentsBySale.get(p.sale_id) || [];
        existing.push({
          method: methodName,
          amount_usd: Number(p.amount_usd) || 0
        });
        paymentsBySale.set(p.sale_id, existing);
      });

      // 4b. Artículos de venta registrados en 'sale_items'
      const itemsBySale = new Map<string, SaleItemRecord[]>();
      saleItemsData.forEach((item: any) => {
        if (!item.sale_id) return;
        const existing = itemsBySale.get(item.sale_id) || [];
        existing.push({
          sku: item.sku || 'S/N',
          name: item.name || 'Producto sin nombre',
          quantity: Number(item.quantity) || 1,
          unit_price_usd: Number(item.unit_price_usd) || 0,
          total_usd: Number(item.total_usd) || ((Number(item.quantity) || 1) * (Number(item.unit_price_usd) || 0))
        });
        itemsBySale.set(item.sale_id, existing);
      });

      // 5. Transacciones de la tabla 'sales' (ya filtradas por servidor)
      const unifiedRecords: SaleRecord[] = [];

      (salesData || []).forEach((s: any) => {
        const cust = s.customer_id ? customerMap.get(s.customer_id) : null;
        const customerName = cust?.name || s.customer_name || 'Consumidor Final';
        const customerDoc = cust?.doc_number || s.customer_doc || 'N/A';

        const rawDocType = (s.doc_type || 'FACTURA').toUpperCase();
        let displayNumber = s.doc_number || s.id.slice(0, 8);
        if (rawDocType === 'FACTURA') {
          displayNumber = displayNumber.startsWith('FACT-') ? displayNumber : `FACT-${displayNumber}`;
        } else if (rawDocType === 'NOTA') {
          displayNumber = displayNumber.startsWith('NE-') ? displayNumber : `NE-${displayNumber}`;
        } else if (rawDocType === 'PEDIDO' || rawDocType === 'PEDIDO_WEB') {
          displayNumber = displayNumber.startsWith('#') || displayNumber.startsWith('PED-') ? displayNumber : `#${displayNumber}`;
        }

        const salePayments = paymentsBySale.get(s.id) || [];
        const saleItems = itemsBySale.get(s.id) || [];
        const paymentDisplay = salePayments && salePayments.length > 0 
          ? Array.from(new Set(salePayments.map(p => p.method))).join(', ') 
          : (s.payment_type || 'Contado');

        unifiedRecords.push({
          id: s.id,
          doc_type: rawDocType,
          doc_number: s.doc_number || s.id.slice(0, 8),
          display_number: displayNumber,
          created_at: s.created_at,
          total_usd: Number(s.total_usd) || 0,
          exchange_rate: Number(s.exchange_rate) > 1 ? Number(s.exchange_rate) : undefined,
          total_ves: Number(s.total_ves) > 0 ? Number(s.total_ves) : undefined,
          discount_percent: Number(s.discount_percent) || 0,
          discount_usd: Number(s.discount_usd) || 0,
          surcharge_usd: Number(s.surcharge_usd) || 0,
          surcharge_reason: s.surcharge_reason || '',
          status: s.status || 'COMPLETADA',
          customer_name: customerName,
          customer_doc: customerDoc,
          payment_method: paymentDisplay,
          items: saleItems,
          payments: salePayments.length > 0 ? salePayments : [{ method: s.payment_type || 'Contado', amount_usd: Number(s.total_usd) || 0 }]
        });
      });

      // 6. Consultar pedidos web desde /api/orders (para incluir pedidos web que aún no se hayan facturado en sales)
      try {
        const ordersRes = await authenticatedFetch('/api/orders');
        if (ordersRes.ok) {
          const json = await ordersRes.json();
          if (json.success && Array.isArray(json.data)) {
            const existingSalesIds = new Set(unifiedRecords.map(r => r.id));
            const existingSalesNums = new Set(unifiedRecords.map(r => r.doc_number));

            json.data.forEach((o: any) => {
              const orderNum = o.order_number || o.id.slice(0, 8);
              if (existingSalesIds.has(o.id) || existingSalesNums.has(orderNum)) {
                return;
              }

              const displayNum = orderNum.startsWith('#') || orderNum.startsWith('PED-') ? orderNum : `#${orderNum}`;

              const oItems: SaleItemRecord[] = (o.items || []).map((it: any) => ({
                sku: it.sku || 'WEB',
                name: it.name || it.product_name || 'Producto Web',
                quantity: Number(it.quantity) || 1,
                unit_price_usd: Number(it.unit_price_usd || it.price) || 0,
                total_usd: Number(it.total_usd || it.total || (Number(it.quantity || 1) * Number(it.unit_price_usd || it.price || 0)))
              }));

              const oPayments: SalePaymentRecord[] = [{
                method: o.payment_method || 'Pago Móvil',
                amount_usd: Number(o.total_usd) || 0
              }];

              unifiedRecords.push({
                id: o.id,
                doc_type: 'PEDIDO_WEB',
                doc_number: orderNum,
                display_number: displayNum,
                created_at: o.created_at,
                total_usd: Number(o.total_usd) || 0,
                exchange_rate: Number(o.exchange_rate) > 1 ? Number(o.exchange_rate) : undefined,
                total_ves: Number(o.total_ves) > 0 ? Number(o.total_ves) : undefined,
                discount_percent: Number(o.discount_percent) || 0,
                discount_usd: Number(o.discount_usd) || 0,
                surcharge_usd: Number(o.surcharge_usd) || 0,
                surcharge_reason: o.surcharge_reason || '',
                status: o.delivery_status || o.payment_status || 'ENTREGADO',
                customer_name: o.customer_name || 'Cliente Web',
                customer_doc: o.customer_doc || 'N/A',
                payment_method: o.payment_method || 'Pago Móvil',
                items: oItems,
                payments: oPayments
              });
            });
          }
        }
      } catch (orderErr) {
        console.warn('Aviso consultando /api/orders:', orderErr);
      }

      // Ordenar cronológicamente descendente
      unifiedRecords.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
      setSales(unifiedRecords);

    } catch (err) {
      console.error('Error fetching sales report:', err);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchSalesReport();
  }, []);

  // Filtrado base por periodo / fechas y tipo de documento
  const now = new Date();
  const salesMatchingPeriodAndDoc = sales.filter(s => {
    const saleDate = new Date(s.created_at);

    // Búsqueda por rango de fechas (Desde, Hasta)
    if (startDate || endDate) {
      if (startDate) {
        const start = new Date(startDate + 'T00:00:00');
        if (saleDate < start) return false;
      }
      if (endDate) {
        const end = new Date(endDate + 'T23:59:59');
        if (saleDate > end) return false;
      }
    } else {
      if (period === 'today') {
        if (saleDate.toDateString() !== now.toDateString()) return false;
      } else if (period === 'week') {
        const diffTime = Math.abs(now.getTime() - saleDate.getTime());
        const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
        if (diffDays > 7) return false;
      } else if (period === 'month') {
        if (saleDate.getMonth() !== now.getMonth() || saleDate.getFullYear() !== now.getFullYear()) return false;
      }
    }

    if (docTypeFilter !== 'TODOS') {
      if (docTypeFilter === 'FACTURA' && s.doc_type !== 'FACTURA') return false;
      if (docTypeFilter === 'NOTA' && s.doc_type !== 'NOTA') return false;
      if (docTypeFilter === 'PEDIDO' && !['PEDIDO', 'PEDIDO_WEB'].includes(s.doc_type)) return false;
    }

    return true;
  });

  // Filtrado reactivo de ventas para vista "VENTAS"
  const filteredSales = salesMatchingPeriodAndDoc.filter(s => {
    if (searchQuery.trim() && reportView === 'VENTAS') {
      const q = searchQuery.toLowerCase();
      const matchDoc = s.display_number.toLowerCase().includes(q) || s.doc_number.toLowerCase().includes(q);
      const matchCustomer = s.customer_name.toLowerCase().includes(q);
      const matchDocNum = (s.customer_doc || '').toLowerCase().includes(q);
      const matchPayment = s.payment_method.toLowerCase().includes(q);
      const matchStatus = s.status.toLowerCase().includes(q);
      if (!matchDoc && !matchCustomer && !matchDocNum && !matchPayment && !matchStatus) return false;
    }
    return true;
  });

  // Cálculo de Productos Más Vendidos a partir del periodo filtrado
  const allProductsList = (() => {
    const map = new Map<string, {
      key: string;
      sku: string;
      name: string;
      totalQuantity: number;
      totalUsd: number;
      totalVes: number;
      ordersCount: number;
    }>();

    salesMatchingPeriodAndDoc.forEach(s => {
      const saleRate = rateFor(s);
      (s.items || []).forEach(it => {
        const key = saleItemKey(it);
        const current = map.get(key) || {
          key,
          sku: it.sku || 'S/N',
          name: it.name || 'Producto sin nombre',
          totalQuantity: 0,
          totalUsd: 0,
          totalVes: 0,
          ordersCount: 0
        };
        current.totalQuantity += Number(it.quantity) || 1;
        current.totalUsd += Number(it.total_usd) || 0;
        current.totalVes += (Number(it.total_usd) || 0) * saleRate;
        current.ordersCount += 1;
        map.set(key, current);
      });
    });

    return Array.from(map.values()).sort((a, b) => b.totalQuantity - a.totalQuantity);
  })();

  // Lista visible según la búsqueda del usuario
  const topProductsList = (() => {
    if (!searchQuery.trim() || reportView !== 'PRODUCTOS') return allProductsList;
    const q = searchQuery.toLowerCase();
    return allProductsList.filter(p => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q));
  })();

  // Detalle del producto elegido: unidades, montos y cada venta que lo incluyó.
  const selectedProduct = selectedProductKey
    ? allProductsList.find(p => p.key === selectedProductKey) || null
    : null;

  const productSalesRows: ProductSalesRow[] = (() => {
    if (!selectedProductKey) return [];
    const rows: ProductSalesRow[] = [];
    salesMatchingPeriodAndDoc.forEach(s => {
      const saleRate = rateFor(s);
      (s.items || []).forEach(it => {
        if (saleItemKey(it) !== selectedProductKey) return;
        const quantity = Number(it.quantity) || 1;
        const totalUsd = Number(it.total_usd) || 0;
        rows.push({
          sale: s,
          quantity,
          unitPriceUsd: Number(it.unit_price_usd) || (quantity > 0 ? totalUsd / quantity : 0),
          totalUsd,
          totalVes: totalUsd * saleRate
        });
      });
    });
    return rows.sort((a, b) => new Date(b.sale.created_at).getTime() - new Date(a.sale.created_at).getTime());
  })();

  const productSalesTotals = productSalesRows.reduce(
    (acc, row) => {
      acc.quantity += row.quantity;
      acc.totalUsd += row.totalUsd;
      acc.totalVes += row.totalVes;
      acc.sales.add(row.sale.id);
      return acc;
    },
    { quantity: 0, totalUsd: 0, totalVes: 0, sales: new Set<string>() }
  );

  // Cálculo de Métodos de Pago a partir del periodo filtrado
  const paymentMethodsList = (() => {
    const map = new Map<string, {
      method: string;
      transactionsCount: number;
      totalUsd: number;
      totalVes: number;
    }>();

    salesMatchingPeriodAndDoc.forEach(s => {
      const saleRate = rateFor(s);
      if (s.payments && s.payments.length > 0) {
        s.payments.forEach(p => {
          const key = p.method || 'Efectivo';
          const current = map.get(key) || {
            method: key,
            transactionsCount: 0,
            totalUsd: 0,
            totalVes: 0
          };
          current.transactionsCount += 1;
          current.totalUsd += Number(p.amount_usd) || 0;
          current.totalVes += (Number(p.amount_usd) || 0) * saleRate;
          map.set(key, current);
        });
      } else {
        const key = s.payment_method || 'Contado';
        const current = map.get(key) || {
          method: key,
          transactionsCount: 0,
          totalUsd: 0,
          totalVes: 0
        };
        current.transactionsCount += 1;
        current.totalUsd += Number(s.total_usd) || 0;
        current.totalVes += (Number(s.total_usd) || 0) * saleRate;
        map.set(key, current);
      }
    });

    let list = Array.from(map.values()).sort((a, b) => b.totalUsd - a.totalUsd);

    if (searchQuery.trim() && reportView === 'METODOS_PAGO') {
      const q = searchQuery.toLowerCase();
      list = list.filter(m => m.method.toLowerCase().includes(q));
    }

    return list;
  })();

  const totalOrders = salesMatchingPeriodAndDoc.length;
  const totalIncome = salesMatchingPeriodAndDoc.reduce((sum, s) => sum + Number(s.total_usd || 0), 0);
  // Suma de los bolívares realmente facturados (cada venta con su tasa histórica)
  const totalIncomeVes = salesMatchingPeriodAndDoc.reduce((sum, s) => sum + vesFor(s), 0);
  const estimatedProfit = totalIncome * 0.35;
  const averageTicket = totalOrders > 0 ? totalIncome / totalOrders : 0;
  const averageTicketVes = totalOrders > 0 ? totalIncomeVes / totalOrders : 0;

  // Exportar a Excel (.xlsx) adaptado a la vista activa
  const handleExportExcel = () => {
    if (reportView === 'PRODUCTOS') {
      if (topProductsList.length === 0) return;
      const rows: Record<string, any>[] = topProductsList.map((p, index) => ({
        'Ranking': `#${index + 1}`,
        'Producto': p.name,
        'SKU': p.sku,
        'Cantidad Vendida': p.totalQuantity,
        'Precio Promedio USD': (p.totalQuantity > 0 ? (p.totalUsd / p.totalQuantity).toFixed(2) : '0.00'),
        'Total USD': p.totalUsd.toFixed(2),
        'Total VES': p.totalVes.toFixed(2),
        '% Participación': totalIncome > 0 ? `${((p.totalUsd / totalIncome) * 100).toFixed(1)}%` : '0%'
      }));

      // Fila de totales de los productos exportados
      const exportedQuantity = topProductsList.reduce((sum, p) => sum + p.totalQuantity, 0);
      const exportedUsd = topProductsList.reduce((sum, p) => sum + p.totalUsd, 0);
      const exportedVes = topProductsList.reduce((sum, p) => sum + p.totalVes, 0);
      rows.push({
        'Ranking': '',
        'Producto': 'TOTAL',
        'SKU': '',
        'Cantidad Vendida': exportedQuantity,
        'Precio Promedio USD': (exportedQuantity > 0 ? (exportedUsd / exportedQuantity).toFixed(2) : '0.00'),
        'Total USD': exportedUsd.toFixed(2),
        'Total VES': exportedVes.toFixed(2),
        '% Participación': totalIncome > 0 ? `${((exportedUsd / totalIncome) * 100).toFixed(1)}%` : '0%'
      });

      const worksheet = createWorksheetWithBusinessHeader('Reporte de Productos Más Vendidos', rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Productos Más Vendidos');

      // Si hay un producto elegido, se agrega su desglose en una hoja aparte.
      if (selectedProduct) {
        const detailRows: Record<string, any>[] = productSalesRows.map(row => ({
          'Fecha': new Date(row.sale.created_at).toLocaleDateString(),
          'N° Comprobante': row.sale.display_number,
          'Tipo': row.sale.doc_type,
          'Cliente': row.sale.customer_name,
          'Cantidad': row.quantity,
          'Precio Unit. USD': row.unitPriceUsd.toFixed(2),
          'Total USD': row.totalUsd.toFixed(2),
          'Total VES': row.totalVes.toFixed(2)
        }));
        detailRows.push({
          'Fecha': '',
          'N° Comprobante': '',
          'Tipo': '',
          'Cliente': 'TOTAL DEL PRODUCTO',
          'Cantidad': productSalesTotals.quantity,
          'Precio Unit. USD': (productSalesTotals.quantity > 0 ? (productSalesTotals.totalUsd / productSalesTotals.quantity).toFixed(2) : '0.00'),
          'Total USD': productSalesTotals.totalUsd.toFixed(2),
          'Total VES': productSalesTotals.totalVes.toFixed(2)
        });
        const detailSheet = createWorksheetWithBusinessHeader(
          `Ventas del producto: ${selectedProduct.name}${selectedProduct.sku && selectedProduct.sku !== 'S/N' ? ` (${selectedProduct.sku})` : ''}`,
          detailRows
        );
        XLSX.utils.book_append_sheet(workbook, detailSheet, 'Detalle Producto');
      }

      XLSX.writeFile(workbook, `Reporte_Productos_Mas_Vendidos_${new Date().toISOString().slice(0, 10)}.xlsx`);
      return;
    }

    if (reportView === 'METODOS_PAGO') {
      if (paymentMethodsList.length === 0) return;
      const rows = paymentMethodsList.map(m => ({
        'Método de Pago': m.method,
        'N° Transacciones': m.transactionsCount,
        'Total Recaudado USD': m.totalUsd.toFixed(2),
        'Total Recaudado VES': m.totalVes.toFixed(2),
        'Ticket Promedio USD': (m.transactionsCount > 0 ? (m.totalUsd / m.transactionsCount).toFixed(2) : '0.00'),
        '% Participación': totalIncome > 0 ? `${((m.totalUsd / totalIncome) * 100).toFixed(1)}%` : '0%'
      }));
      const worksheet = createWorksheetWithBusinessHeader('Reporte de Métodos de Pago', rows);
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, worksheet, 'Metodos de Pago');
      XLSX.writeFile(workbook, `Reporte_Metodos_Pago_${new Date().toISOString().slice(0, 10)}.xlsx`);
      return;
    }

    // Default: VENTAS
    if (filteredSales.length === 0) return;
    const rows = filteredSales.map(s => ({
      'Fecha': new Date(s.created_at).toLocaleDateString(),
      'N° Comprobante': s.display_number,
      'Tipo de Documento': s.doc_type,
      'Cliente': s.customer_name,
      'Identificación / RIF': s.customer_doc || 'N/A',
      'Métodos de Pago': s.payment_method,
      'Monto USD': Number(s.total_usd).toFixed(2),
      'Descuento %': (Number(s.discount_percent) || 0) > 0 ? Number(s.discount_percent).toFixed(2) : '0.00',
      'Descuento USD': (Number(s.discount_usd) || 0) > 0 ? Number(s.discount_usd).toFixed(2) : '0.00',
      'Cargo Adicional USD': (Number(s.surcharge_usd) || 0) > 0 ? Number(s.surcharge_usd).toFixed(2) : '0.00',
      'Motivo del Cargo': s.surcharge_reason || '',
      'Monto VES': vesFor(s).toFixed(2),
      'Estado': s.status
    }));

    const worksheet = createWorksheetWithBusinessHeader('Reporte General de Ventas', rows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Reporte de Ventas');
    XLSX.writeFile(workbook, `Reporte_Ventas_${new Date().toISOString().slice(0, 10)}.xlsx`);
  };

  const handleExportXLS = () => {
    setIsExportMenuOpen(false);
    handleExportExcel();
  };

  // Exportar a CSV (.csv) adaptado a la vista activa
  const handleExportCSV = () => {
    setIsExportMenuOpen(false);

    if (reportView === 'PRODUCTOS') {
      if (topProductsList.length === 0) return;
      const headers = ['Ranking', 'Producto', 'SKU', 'Cantidad Vendida', 'Precio Promedio USD', 'Total USD', 'Total VES', '% Participación'];
      const rows = topProductsList.map((p, index) => [
        `"#${index + 1}"`,
        `"${p.name.replace(/"/g, '""')}"`,
        `"${p.sku.replace(/"/g, '""')}"`,
        p.totalQuantity,
        (p.totalQuantity > 0 ? (p.totalUsd / p.totalQuantity).toFixed(2) : '0.00'),
        p.totalUsd.toFixed(2),
        p.totalVes.toFixed(2),
        totalIncome > 0 ? `"${((p.totalUsd / totalIncome) * 100).toFixed(1)}%"` : '"0%"'
      ].join(','));

      // Fila de totales de los productos exportados
      const exportedQuantity = topProductsList.reduce((sum, p) => sum + p.totalQuantity, 0);
      const exportedUsd = topProductsList.reduce((sum, p) => sum + p.totalUsd, 0);
      const exportedVes = topProductsList.reduce((sum, p) => sum + p.totalVes, 0);
      rows.push([
        '""',
        '"TOTAL"',
        '""',
        exportedQuantity,
        (exportedQuantity > 0 ? (exportedUsd / exportedQuantity).toFixed(2) : '0.00'),
        exportedUsd.toFixed(2),
        exportedVes.toFixed(2),
        totalIncome > 0 ? `"${((exportedUsd / totalIncome) * 100).toFixed(1)}%"` : '"0%"'
      ].join(','));

      // Si hay un producto elegido, su desglose se agrega al final del archivo.
      if (selectedProduct && productSalesRows.length > 0) {
        rows.push('');
        rows.push(`"DETALLE DEL PRODUCTO: ${selectedProduct.name.replace(/"/g, '""')} (${selectedProduct.sku.replace(/"/g, '""')})"`);
        rows.push(['Fecha', 'N° Comprobante', 'Tipo', 'Cliente', 'Cantidad', 'Precio Unit. USD', 'Total USD', 'Total VES'].join(','));
        productSalesRows.forEach(row => {
          rows.push([
            `"${new Date(row.sale.created_at).toLocaleDateString()}"`,
            `"${row.sale.display_number.replace(/"/g, '""')}"`,
            `"${row.sale.doc_type.replace(/"/g, '""')}"`,
            `"${row.sale.customer_name.replace(/"/g, '""')}"`,
            row.quantity,
            row.unitPriceUsd.toFixed(2),
            row.totalUsd.toFixed(2),
            row.totalVes.toFixed(2)
          ].join(','));
        });
        rows.push([
          '""',
          '""',
          '""',
          '"TOTAL DEL PRODUCTO"',
          productSalesTotals.quantity,
          (productSalesTotals.quantity > 0 ? (productSalesTotals.totalUsd / productSalesTotals.quantity).toFixed(2) : '0.00'),
          productSalesTotals.totalUsd.toFixed(2),
          productSalesTotals.totalVes.toFixed(2)
        ].join(','));
      }

      const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `Reporte_Productos_Mas_Vendidos_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    if (reportView === 'METODOS_PAGO') {
      if (paymentMethodsList.length === 0) return;
      const headers = ['Método de Pago', 'N° Transacciones', 'Total Recaudado USD', 'Total Recaudado VES', 'Ticket Promedio USD', '% Participación'];
      const rows = paymentMethodsList.map(m => [
        `"${m.method.replace(/"/g, '""')}"`,
        m.transactionsCount,
        m.totalUsd.toFixed(2),
        m.totalVes.toFixed(2),
        (m.transactionsCount > 0 ? (m.totalUsd / m.transactionsCount).toFixed(2) : '0.00'),
        totalIncome > 0 ? `"${((m.totalUsd / totalIncome) * 100).toFixed(1)}%"` : '"0%"'
      ].join(','));
      const csvContent = '\uFEFF' + [headers.join(','), ...rows].join('\r\n');
      const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.setAttribute('href', url);
      link.setAttribute('download', `Reporte_Metodos_Pago_${new Date().toISOString().slice(0, 10)}.csv`);
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      return;
    }

    if (filteredSales.length === 0) return;

    const headers = [
      'Fecha',
      'N° Comprobante',
      'Tipo de Documento',
      'Cliente',
      'Identificación / RIF',
      'Métodos de Pago',
      'Monto USD',
      'Descuento %',
      'Descuento USD',
      'Cargo Adicional USD',
      'Motivo del Cargo',
      'Monto VES',
      'Estado'
    ];

    const rows = filteredSales.map(s => {
      const fecha = new Date(s.created_at).toLocaleDateString();
      return [
        `"${fecha}"`,
        `"${s.display_number || ''}"`,
        `"${s.doc_type || ''}"`,
        `"${(s.customer_name || '').replace(/"/g, '""')}"`,
        `"${(s.customer_doc || 'N/A').replace(/"/g, '""')}"`,
        `"${(s.payment_method || '').replace(/"/g, '""')}"`,
        Number(s.total_usd || 0).toFixed(2),
        Number(s.discount_percent || 0).toFixed(2),
        Number(s.discount_usd || 0).toFixed(2),
        Number(s.surcharge_usd || 0).toFixed(2),
        `"${(s.surcharge_reason || '').replace(/"/g, '""')}"`,
        vesFor(s).toFixed(2),
        `"${s.status || ''}"`
      ].join(',');
    });

    const business = getBusinessProfile();
    const metaHeader = [
      `# ${business.businessName}`,
      `# RIF: ${business.rif} | Tel: ${business.phone}${business.address ? ` | Dirección: ${business.address}` : ''}`,
      `# Fecha de Emisión: ${new Date().toLocaleString('es-VE')}`
    ];
    const csvContent = '\uFEFF' + [...metaHeader, headers.join(','), ...rows].join('\r\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `Reporte_Ventas_${new Date().toISOString().slice(0, 10)}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handlePrint = () => {
    setIsExportMenuOpen(false);
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Permite las ventanas emergentes para generar el reporte de impresión.');
      return;
    }

    const business = getBusinessProfile();
    let title = 'Reporte General de Ventas';
    let tableHtml = '';

    if (reportView === 'PRODUCTOS') {
      title = 'Reporte de Productos Más Vendidos';
      tableHtml = `
        <table>
          <thead>
            <tr>
              <th>Ranking</th>
              <th>Producto</th>
              <th>SKU</th>
              <th style="text-align: center;">Cantidad Vendida</th>
              <th style="text-align: right;">Precio Prom. USD</th>
              <th style="text-align: right;">Total USD</th>
              <th style="text-align: right;">Total VES</th>
              <th style="text-align: right;">% Part.</th>
            </tr>
          </thead>
          <tbody>
            ${topProductsList.map((p, idx) => `
              <tr>
                <td>#${idx + 1}</td>
                <td><b>${p.name}</b></td>
                <td>${p.sku}</td>
                <td style="text-align: center;">${p.totalQuantity}</td>
                <td style="text-align: right;">$${p.totalQuantity > 0 ? (p.totalUsd / p.totalQuantity).toFixed(2) : '0.00'}</td>
                <td style="text-align: right;">$${p.totalUsd.toFixed(2)}</td>
                <td style="text-align: right;">Bs. ${p.totalVes.toFixed(2)}</td>
                <td style="text-align: right;">${totalIncome > 0 ? `${((p.totalUsd / totalIncome) * 100).toFixed(1)}%` : '0%'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else if (reportView === 'METODOS_PAGO') {
      title = 'Reporte de Métodos de Pago';
      tableHtml = `
        <table>
          <thead>
            <tr>
              <th>Método de Pago</th>
              <th style="text-align: center;">N° Transacciones</th>
              <th style="text-align: right;">Total Recaudado USD</th>
              <th style="text-align: right;">Total Recaudado VES</th>
              <th style="text-align: right;">Ticket Promedio USD</th>
              <th style="text-align: right;">% Part.</th>
            </tr>
          </thead>
          <tbody>
            ${paymentMethodsList.map(m => `
              <tr>
                <td><b>${m.method}</b></td>
                <td style="text-align: center;">${m.transactionsCount}</td>
                <td style="text-align: right;">$${m.totalUsd.toFixed(2)}</td>
                <td style="text-align: right;">Bs. ${m.totalVes.toFixed(2)}</td>
                <td style="text-align: right;">$${m.transactionsCount > 0 ? (m.totalUsd / m.transactionsCount).toFixed(2) : '0.00'}</td>
                <td style="text-align: right;">${totalIncome > 0 ? `${((m.totalUsd / totalIncome) * 100).toFixed(1)}%` : '0%'}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    } else {
      title = 'Reporte General de Ventas';
      tableHtml = `
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>N° Comprobante</th>
              <th>Tipo</th>
              <th>Cliente</th>
              <th>RIF / C.I.</th>
              <th>Métodos de Pago</th>
              <th style="text-align: right;">Monto USD</th>
              <th style="text-align: right;">Descuento</th>
              <th style="text-align: right;">Cargo Adicional</th>
              <th style="text-align: right;">Monto VES</th>
              <th>Estado</th>
            </tr>
          </thead>
          <tbody>
            ${filteredSales.map(s => `
              <tr>
                <td>${new Date(s.created_at).toLocaleDateString()}</td>
                <td><b>${s.display_number}</b></td>
                <td>${s.doc_type}</td>
                <td>${s.customer_name}</td>
                <td>${s.customer_doc || 'N/A'}</td>
                <td>${s.payment_method}</td>
                <td style="text-align: right;">$${Number(s.total_usd).toFixed(2)}</td>
                <td style="text-align: right;">
                  ${(Number(s.discount_usd) || 0) > 0
                    ? `-$${Number(s.discount_usd).toFixed(2)}${(Number(s.discount_percent) || 0) > 0 ? ` (${Number(s.discount_percent).toFixed(2)}%)` : ''}`
                    : '—'}
                </td>
                <td style="text-align: right;">
                  ${(Number(s.surcharge_usd) || 0) > 0
                    ? `+$${Number(s.surcharge_usd).toFixed(2)}${s.surcharge_reason ? `<br><span style="font-size:10px;color:#64748b;">${s.surcharge_reason}</span>` : ''}`
                    : '—'}
                </td>
                <td style="text-align: right;">Bs. ${vesFor(s).toFixed(2)}</td>
                <td>${s.status}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      `;
    }

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>${title} - ${business.businessName}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; padding: 25px; margin: 0; background: #ffffff; }
          .header-banner { background-color: #4b5563; color: #ffffff; padding: 16px; border-radius: 6px; margin-bottom: 20px; }
          .header-banner h2 { color: #ffffff; margin: 0 0 4px; font-size: 18px; font-weight: 800; }
          .header-banner p { color: #e5e7eb; font-size: 12px; margin: 0; }
          table { width: 100%; border-collapse: collapse; margin-top: 15px; font-size: 11.5px; }
          th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
          th { background: #4b5563; color: #ffffff; font-weight: bold; }
          tr:nth-child(even) { background: #f8fafc; }
          .footer { margin-top: 30px; font-size: 11px; color: #94a3b8; text-align: right; }
          @media print {
            body { -webkit-print-color-adjust: exact; print-color-adjust: exact; padding: 0; }
          }
        </style>
      </head>
      <body>
        ${getReportHeaderHtml(title, `Generado el: ${new Date().toLocaleString()} | Tasa BCV de referencia: ${exchangeRate.toFixed(2)} Bs/USD (cada documento conserva la tasa de su fecha)`)}
        ${tableHtml}
        ${getReportFooterHtml()}
        <script>
          setTimeout(function() {
            window.print();
          }, 500);
        </script>
      </body>
      </html>
    `;

    printWindow.document.write(htmlContent);
    printWindow.document.close();
  };

  // Imprime el detalle del producto elegido: totales y cada venta que lo incluyó.
  const handlePrintProduct = () => {
    if (!selectedProduct) return;
    const printWindow = window.open('', '_blank');
    if (!printWindow) {
      alert('Permite las ventanas emergentes para imprimir el detalle del producto.');
      return;
    }

    const business = getBusinessProfile();
    const productName = selectedProduct.name;
    const productSku = selectedProduct.sku;
    const averagePrice = productSalesTotals.quantity > 0 ? productSalesTotals.totalUsd / productSalesTotals.quantity : 0;

    const rowsHtml = productSalesRows.map(row => `
      <tr>
        <td>${new Date(row.sale.created_at).toLocaleDateString()}</td>
        <td><b>${escapeReportHtml(row.sale.display_number)}</b></td>
        <td>${escapeReportHtml(row.sale.doc_type)}</td>
        <td>${escapeReportHtml(row.sale.customer_name)}</td>
        <td style="text-align: center;">${row.quantity}</td>
        <td style="text-align: right;">$${row.unitPriceUsd.toFixed(2)}</td>
        <td style="text-align: right;">$${row.totalUsd.toFixed(2)}</td>
        <td style="text-align: right;">Bs. ${row.totalVes.toFixed(2)}</td>
      </tr>
    `).join('');

    const htmlContent = `
      <!DOCTYPE html>
      <html>
      <head>
        <title>Ventas del producto ${escapeReportHtml(productName)} - ${business.businessName}</title>
        <style>
          body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #1e293b; padding: 25px; margin: 0; background: #ffffff; }
          h1 { font-size: 18px; margin: 0 0 4px; }
          .sub { font-size: 12px; color: #64748b; margin: 0 0 16px; }
          .summary { display: flex; flex-wrap: wrap; gap: 10px; margin: 18px 0; }
          .box { flex: 1 1 160px; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; }
          .box .label { font-size: 10px; text-transform: uppercase; letter-spacing: 0.05em; color: #64748b; font-weight: 700; }
          .box .value { font-size: 16px; font-weight: 800; margin-top: 4px; }
          table { width: 100%; border-collapse: collapse; margin-top: 10px; font-size: 11.5px; }
          th, td { border: 1px solid #cbd5e1; padding: 7px 9px; text-align: left; }
          th { background: #4b5563; color: #ffffff; }
          tr:nth-child(even) { background: #f8fafc; }
          tfoot td { background: #f1f5f9; font-weight: 800; }
          .footer { margin-top: 30px; font-size: 11px; color: #94a3b8; text-align: right; }
          @media print { body { padding: 0; -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
        </style>
      </head>
      <body>
        <h1>Ventas del producto: ${escapeReportHtml(productName)}</h1>
        <p class="sub">SKU: ${escapeReportHtml(productSku)} · Generado el ${new Date().toLocaleString()} · Tasa BCV de referencia: ${exchangeRate.toFixed(2)} Bs/USD (cada venta conserva la tasa de su fecha)</p>
        <div class="summary">
          <div class="box"><div class="label">Unidades vendidas</div><div class="value">${productSalesTotals.quantity}</div></div>
          <div class="box"><div class="label">Total ventas USD</div><div class="value">$${productSalesTotals.totalUsd.toFixed(2)}</div></div>
          <div class="box"><div class="label">Total ventas VES</div><div class="value">Bs. ${productSalesTotals.totalVes.toFixed(2)}</div></div>
          <div class="box"><div class="label">Comprobantes</div><div class="value">${productSalesTotals.sales.size}</div></div>
          <div class="box"><div class="label">Precio promedio USD</div><div class="value">$${averagePrice.toFixed(2)}</div></div>
        </div>
        <table>
          <thead>
            <tr>
              <th>Fecha</th>
              <th>N° Comprobante</th>
              <th>Tipo</th>
              <th>Cliente</th>
              <th style="text-align: center;">Cantidad</th>
              <th style="text-align: right;">Precio Unit. USD</th>
              <th style="text-align: right;">Total USD</th>
              <th style="text-align: right;">Total VES</th>
            </tr>
          </thead>
          <tbody>${rowsHtml}</tbody>
          <tfoot>
            <tr>
              <td colspan="4">TOTAL DEL PRODUCTO</td>
              <td style="text-align: center;">${productSalesTotals.quantity}</td>
              <td style="text-align: right;">$${averagePrice.toFixed(2)}</td>
              <td style="text-align: right;">$${productSalesTotals.totalUsd.toFixed(2)}</td>
              <td style="text-align: right;">Bs. ${productSalesTotals.totalVes.toFixed(2)}</td>
            </tr>
          </tfoot>
        </table>
        ${getReportFooterHtml()}
        <script>
          setTimeout(function() { window.print(); }, 500);
        </script>
      </body>
      </html>
    `;

    printWindow.document.write(htmlContent);
    printWindow.document.close();
  };

  const renderDocTypeBadge = (type: string) => {
    switch (type.toUpperCase()) {
      case 'FACTURA':
        return <Badge tone="success">📄 <span>Factura</span></Badge>;
      case 'NOTA':
        // En móvil la etiqueta se abrevia (Notas ocupan la línea del detalle)
        return (
          <Badge tone="warning">
            🚚 <span className="rep-long">Nota Entrega</span>
            <span className="rep-short">Nota</span>
          </Badge>
        );
      case 'PEDIDO':
      case 'PEDIDO_WEB':
        return (
          <Badge tone="brand">
            🌐 <span className="rep-long">Pedido Web</span>
            <span className="rep-short">Ped. Web</span>
          </Badge>
        );
      default:
        return <Badge tone="brand">{type}</Badge>;
    }
  };

  return (
    <div className="content rep-sales-root">
      {/* Header */}
      <div className="page-head">
        <div>
          <h1>Reporte de Ventas</h1>
        </div>
        <div className="actions rep-head-actions" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Button
            className="rep-sync-btn"
            variant="secondary"
            onClick={fetchSalesReport}
            disabled={isLoading}
            title="Sincronizar comprobantes y ventas en tiempo real"
            style={{ height: 38, padding: '0 12px', fontSize: 13, fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            <span className="rep-long">Sincronizar</span>
            <span className="rep-short">Sinc</span>
          </Button>
          
          {/* Dropdown Exportar con click interactivo y anclaje relativo */}
          <div ref={exportMenuRef} style={{ position: 'relative', display: 'inline-block' }}>
            <Button 
              variant="secondary" 
              onClick={() => setIsExportMenuOpen(prev => !prev)}
              style={{
                height: 38,
                padding: '0 14px',
                fontSize: 13,
                fontWeight: 600,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6
              }}
            >
              <FileDown size={15} />
              <span className="rep-long">Exportar</span>
              <ChevronDown size={14} style={{ transform: isExportMenuOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.2s' }} />
            </Button>

            {isExportMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  right: 0,
                  top: 'calc(100% + 6px)',
                  zIndex: 9999,
                  minWidth: 200,
                  background: 'var(--surface, #ffffff)',
                  border: '1px solid var(--border)',
                  borderRadius: 'var(--radius-md, 10px)',
                  boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.15)',
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2
                }}
              >
                <button
                  type="button"
                  onClick={handleExportXLS}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text)',
                    fontSize: 13,
                    fontWeight: 500,
                    textAlign: 'left',
                    cursor: 'pointer'
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--brand-50, #FFFDEB)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <FileSpreadsheet size={15} style={{ color: '#15803D' }} />
                  <span>Exportar Excel (.xlsx)</span>
                </button>

                <button
                  type="button"
                  onClick={handleExportCSV}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text)',
                    fontSize: 13,
                    fontWeight: 500,
                    textAlign: 'left',
                    cursor: 'pointer'
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--brand-50, #FFFDEB)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <FileText size={15} style={{ color: 'var(--brand-600, #2D2E32)' }} />
                  <span>Exportar CSV (.csv)</span>
                </button>

                <button
                  type="button"
                  onClick={handlePrint}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    width: '100%',
                    padding: '8px 12px',
                    borderRadius: 6,
                    border: 'none',
                    background: 'transparent',
                    color: 'var(--text)',
                    fontSize: 13,
                    fontWeight: 500,
                    textAlign: 'left',
                    cursor: 'pointer'
                  }}
                  onMouseEnter={e => e.currentTarget.style.background = 'var(--brand-50, #FFFDEB)'}
                  onMouseLeave={e => e.currentTarget.style.background = 'transparent'}
                >
                  <Printer size={15} style={{ color: 'var(--muted)' }} />
                  <span>Imprimir / PDF</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Toolbar / Filtros de Periodo con Búsqueda por Fechas */}
      <div className="toolbar flex-nowrap gap-2 items-center bg-white p-3 rounded-xl border border-border shadow-xs mb-6 overflow-x-auto" style={{ flexWrap: 'wrap', rowGap: 8 }}>
        <span className="text-xs font-bold uppercase tracking-wider text-muted mr-2">Periodo:</span>
        {[
          { id: 'today', label: 'Hoy' },
          { id: 'week', label: 'Esta Semana' },
          { id: 'month', label: 'Este Mes' },
          { id: 'all', label: 'Histórico' }
        ].map(p => (
          <Button
            key={p.id}
            variant={period === p.id && !startDate && !endDate ? 'primary' : 'secondary'}
            onClick={() => {
              setPeriod(p.id as any);
              setStartDate('');
              setEndDate('');
            }}
          >
            {p.label}
          </Button>
        ))}

        <div className="h-4 w-px bg-border mx-2 hidden sm:block"></div>

        {/* Búsqueda por fechas: Estilo unificado ERP (Desde [input] hasta [input]) */}
        <div className="flex items-end gap-2 flex-nowrap" style={{ display: 'flex', alignItems: 'flex-end', flexWrap: 'wrap', rowGap: 8 }}>
          <div className="flex items-center gap-1.5">
            <span className="rep-date-label text-xs font-bold uppercase tracking-wider text-muted whitespace-nowrap">
              <span className="rep-long">Desde:</span>
              <span className="rep-short">Fec inicio:</span>
            </span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setPeriod('custom');
              }}
              className="input text-xs"
              style={{ width: 'min(130px, 38vw)', height: '36px', padding: '0 8px' }}
              title="Fecha inicial (Desde)"
            />
          </div>

          <div className="flex items-center gap-1.5">
            <span className="rep-date-label text-xs font-bold uppercase tracking-wider text-muted whitespace-nowrap">
              <span className="rep-long">Hasta:</span>
              <span className="rep-short">Fecha final:</span>
            </span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setPeriod('custom');
              }}
              className="input text-xs"
              style={{ width: 'min(130px, 38vw)', height: '36px', padding: '0 8px' }}
              title="Fecha final (Hasta)"
            />
          </div>

          {(startDate || endDate) && (
            <Button
              variant="ghost"
              onClick={() => {
                setStartDate('');
                setEndDate('');
                setPeriod('month');
              }}
              style={{ height: '34px', fontSize: '11px', padding: '0 8px', color: 'var(--muted)' }}
              title="Restablecer fechas"
            >
              Limpiar
            </Button>
          )}
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-4 mb-6">
        <Card>
          <div className="kpi-label">Total Órdenes / Ventas</div>
          <div className="kpi-value">{isLoading ? '—' : totalOrders}</div>
          <div className="muted small">Transacciones comerciales validadas</div>
        </Card>
        <Card>
          <div className="kpi-label">Total Ingresos Facturados</div>
          <div className="kpi-value">{isLoading ? '—' : formatUSD(totalIncome)}</div>
          <div className="muted small">Equivalente: {formatVES(totalIncomeVes)}</div>
        </Card>
        <Card>
          <div className="kpi-label">Utilidad Estimada</div>
          <div className="kpi-value positive">{isLoading ? '—' : formatUSD(estimatedProfit)}</div>
          <div className="muted small">Margen comercial bruto</div>
        </Card>
        <Card>
          <div className="kpi-label">Ticket Promedio</div>
          <div className="kpi-value">{isLoading ? '—' : formatUSD(averageTicket)}</div>
          <div className="muted small">Equivalente: {formatVES(averageTicketVes)}</div>
        </Card>
      </div>

      {/* Search Toolbar con texto 'Filtra por:' antes de metodos de pagos y desplegable de documentos */}
      <div className="toolbar mb-4 flex-wrap gap-3 items-center" style={{ flexWrap: 'wrap', rowGap: 8 }}>
        <div className="search" style={{ width: '100%', maxWidth: 420, minWidth: 0 }}>
          <Search className="w-4 h-4" />
          <input
            type="text"
            placeholder={
              reportView === 'PRODUCTOS'
                ? "Buscar producto por nombre o SKU..."
                : reportView === 'METODOS_PAGO'
                  ? "Buscar método de pago..."
                  : "Buscar por N° comprobante, cliente, cédula/RIF o banco..."
            }
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            className="input"
            style={{ width: '100%', minWidth: 0 }}
          />
        </div>

        {/* 1. Antes de métodos de pagos, colocamos el texto "Filtra por:" */}
        <div className="flex items-center gap-2">
          <span className="text-xs font-bold uppercase tracking-wider text-muted whitespace-nowrap">Filtra por:</span>
          <select
            value={reportView}
            onChange={(e) => setReportView(e.target.value as any)}
            className="input text-xs font-semibold"
            style={{ width: 'auto', minWidth: '190px', height: '38px', padding: '0 10px' }}
          >
            <option value="VENTAS">Detalle de Ventas</option>
            <option value="PRODUCTOS">Productos + Vendidos</option>
            <option value="METODOS_PAGO">Metodos de Pagos</option>
          </select>
        </div>

        {/* Campo desplegable de documentos al lado */}
        <select
          value={docTypeFilter}
          onChange={(e) => setDocTypeFilter(e.target.value)}
          className="input text-xs font-semibold"
          style={{ width: 'auto', minWidth: '180px', height: '38px', padding: '0 10px' }}
        >
          <option value="TODOS">Todos los comprobantes</option>
          <option value="FACTURA">Facturas</option>
          <option value="NOTA">Notas de Entrega</option>
          <option value="PEDIDO">Pedidos Web</option>
        </select>
      </div>

      {/* Table / Vista según reportView */}
      <Card>
        {reportView === 'VENTAS' && (
          <>
            <div className="section-head">
              <h3>Detalle de Transacciones</h3>
              <span className="badge brand">{filteredSales.length} comprobantes</span>
            </div>
            {filteredSales.length === 0 ? (
              <MobileEmptyState title="No se encontraron ventas para los filtros seleccionados." />
            ) : (
              <div className="table-wrap">
                <table className="table rep-sales-table">
                  <thead>
                    <tr>
                      <th>Fecha</th>
                      <th>N° Comprobante</th>
                      <th>Tipo</th>
                      <th>Cliente</th>
                      <th>Método / Cuenta de Pago</th>
                      <th className="num">Monto USD</th>
                      <th className="num rep-col-oculta">Monto VES</th>
                      <th className="rep-col-oculta">Estado</th>
                      <th className="num">Acción</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredSales.map((mov) => (
                      <tr key={mov.id}>
                        <td className="muted">{new Date(mov.created_at).toLocaleDateString()}</td>
                        <td className="font-bold">{mov.display_number}</td>
                        <td>{renderDocTypeBadge(mov.doc_type)}</td>
                        <td className="rep-customer">
                          <div className="font-semibold">{mov.customer_name}</div>
                          {mov.customer_doc && mov.customer_doc !== 'N/A' && (
                            <div className="small muted">{mov.customer_doc}</div>
                          )}
                        </td>
                        <td className="rep-method">
                          <span className="badge" style={{ background: '#f0f1f6', color: '#5f6572' }}>
                            {mov.payment_method}
                          </span>
                        </td>
                        <td className="num font-bold">
                          <span
                            aria-hidden="true"
                            className="rep-dot"
                            style={{
                              background:
                                mov.status === 'COMPLETADA' || mov.status === 'ENTREGADO' || mov.status === 'PAGADO'
                                  ? '#22c55e'
                                  : '#f59e0b'
                            }}
                          />
                          {formatUSD(Number(mov.total_usd))}
                          {(Number(mov.discount_usd) || 0) > 0 && (
                            <div className="small muted" style={{ fontWeight: 500, color: '#15803D' }}>
                              Desc.{mov.discount_percent ? ` ${mov.discount_percent}%` : ''} -{formatUSD(Number(mov.discount_usd))}
                            </div>
                          )}
                          {(Number(mov.surcharge_usd) || 0) > 0 && (
                            <div className="small muted" style={{ fontWeight: 500 }} title={mov.surcharge_reason || 'Cargo adicional'}>
                              Cargo +{formatUSD(Number(mov.surcharge_usd))}
                            </div>
                          )}
                        </td>
                        <td className="num muted rep-col-oculta">{formatVES(vesFor(mov))}</td>
                        <td className="rep-col-oculta">
                          <span className={`badge ${mov.status === 'COMPLETADA' || mov.status === 'ENTREGADO' || mov.status === 'PAGADO' ? 'success' : 'warning'}`}>
                            {mov.status}
                          </span>
                        </td>
                        <td className="num">
                          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6, justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn ghost"
                              title="Abrir formulario y ficha completa"
                              onClick={() => navigate(`/ventas-flash/reporte/${mov.id}`)}
                              style={{
                                width: 36,
                                height: 36,
                                padding: 0,
                                borderRadius: 8,
                                border: '1px solid var(--border)',
                                background: '#f5f3f7',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: 'var(--text)'
                              }}
                            >
                              <ExternalLink size={14} style={{ backgroundColor: '#f5f3f7' }} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {reportView === 'PRODUCTOS' && (
          <>
            <div className="section-head rep-prod-head">
              <h3>Ranking de Productos Más Vendidos</h3>
              <div className="rep-prod-head__actions">
                <select
                  className="input rep-prod-picker"
                  value={selectedProductKey ?? ''}
                  onChange={(e) => setSelectedProductKey(e.target.value || null)}
                  aria-label="Ver un producto específico"
                  title="Buscar y ver un producto específico"
                >
                  <option value="">Ver un producto específico…</option>
                  {allProductsList.map(p => (
                    <option key={p.key} value={p.key}>
                      {p.name}{p.sku && p.sku !== 'S/N' ? ` · ${p.sku}` : ''}
                    </option>
                  ))}
                </select>
                <span className="badge brand">{topProductsList.length} artículos</span>
              </div>
            </div>

            {selectedProduct && (
              <div className="rep-prod-detail">
                <div className="rep-prod-detail__head">
                  <div style={{ minWidth: 0 }}>
                    <div className="rep-prod-detail__kicker">Detalle del producto</div>
                    <h4 className="rep-prod-detail__title">{selectedProduct.name}</h4>
                    <div className="rep-prod-detail__sub">
                      SKU {selectedProduct.sku} · {productSalesTotals.sales.size} comprobante(s) · {productSalesRows.length} línea(s) de venta
                    </div>
                  </div>
                  <div className="rep-prod-detail__actions">
                    <Button
                      variant="secondary"
                      onClick={handlePrintProduct}
                      style={{ height: 32, padding: '0 10px', fontSize: 11, fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: 6 }}
                    >
                      <Printer size={13} /> Imprimir
                    </Button>
                    <button
                      type="button"
                      onClick={() => setSelectedProductKey(null)}
                      aria-label="Cerrar detalle del producto"
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 8,
                        border: '1px solid var(--border)',
                        background: '#fff',
                        color: '#475569',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        cursor: 'pointer'
                      }}
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>

                <div className="rep-prod-detail__kpis">
                  <div className="rep-prod-kpi">
                    <div className="rep-prod-kpi__label">Unidades vendidas</div>
                    <div className="rep-prod-kpi__value">{productSalesTotals.quantity}</div>
                  </div>
                  <div className="rep-prod-kpi">
                    <div className="rep-prod-kpi__label">Total ventas USD</div>
                    <div className="rep-prod-kpi__value">{formatUSD(productSalesTotals.totalUsd)}</div>
                  </div>
                  <div className="rep-prod-kpi">
                    <div className="rep-prod-kpi__label">Total ventas VES</div>
                    <div className="rep-prod-kpi__value">{formatVES(productSalesTotals.totalVes)}</div>
                  </div>
                  <div className="rep-prod-kpi">
                    <div className="rep-prod-kpi__label">Comprobantes</div>
                    <div className="rep-prod-kpi__value">{productSalesTotals.sales.size}</div>
                  </div>
                  <div className="rep-prod-kpi">
                    <div className="rep-prod-kpi__label">Precio promedio USD</div>
                    <div className="rep-prod-kpi__value">
                      {formatUSD(productSalesTotals.quantity > 0 ? productSalesTotals.totalUsd / productSalesTotals.quantity : 0)}
                    </div>
                  </div>
                </div>

                {productSalesRows.length === 0 ? (
                  <MobileEmptyState title="Este producto no tiene ventas en el rango de fechas seleccionado." />
                ) : (
                  <div className="rep-prod-sales">
                    <div className="rep-prod-sales__head">
                      <span>Fecha</span>
                      <span>Comprobante</span>
                      <span>Cliente</span>
                      <span className="num">Cant.</span>
                      <span className="num">Precio USD</span>
                      <span className="num">Total USD</span>
                      <span className="num">Total VES</span>
                    </div>
                    {productSalesRows.map((row, index) => (
                      <div className="rep-prod-sales__row" key={row.sale.id + '-' + index}>
                        <span data-label="Fecha">{new Date(row.sale.created_at).toLocaleDateString()}</span>
                        <span data-label="Comprobante"><b>{row.sale.display_number}</b></span>
                        <span data-label="Cliente" className="is-wide">{row.sale.customer_name}</span>
                        <span data-label="Cant." className="num">{row.quantity}</span>
                        <span data-label="Precio USD" className="num">{formatUSD(row.unitPriceUsd)}</span>
                        <span data-label="Total USD" className="num">{formatUSD(row.totalUsd)}</span>
                        <span data-label="Total VES" className="num">{formatVES(row.totalVes)}</span>
                      </div>
                    ))}
                    <div className="rep-prod-sales__row is-total">
                      <span data-label="Total" className="is-total-label">TOTAL DEL PRODUCTO</span>
                      <span data-label="Cant." className="num">{productSalesTotals.quantity}</span>
                      <span data-label="Precio USD" className="num">
                        {formatUSD(productSalesTotals.quantity > 0 ? productSalesTotals.totalUsd / productSalesTotals.quantity : 0)}
                      </span>
                      <span data-label="Total USD" className="num">{formatUSD(productSalesTotals.totalUsd)}</span>
                      <span data-label="Total VES" className="num">{formatVES(productSalesTotals.totalVes)}</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {topProductsList.length === 0 ? (
              <MobileEmptyState title="No se registraron productos vendidos en el rango de fechas seleccionado." />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th style={{ width: 60 }}>#</th>
                      <th>Producto / Descripción</th>
                      <th>SKU</th>
                      <th className="num">Unidades Vendidas</th>
                      <th className="num">Precio Prom. USD</th>
                      <th className="num">Total USD</th>
                      <th className="num">Total VES</th>
                      <th style={{ width: 160 }}>Participación</th>
                    </tr>
                  </thead>
                  <tbody>
                    {topProductsList.map((prod, index) => {
                      const sharePercent = totalIncome > 0 ? (prod.totalUsd / totalIncome) * 100 : 0;
                      const avgPrice = prod.totalQuantity > 0 ? prod.totalUsd / prod.totalQuantity : 0;
                      const isSelected = selectedProductKey === prod.key;
                      return (
                        <tr
                          key={prod.key}
                          className={`rep-prod-row${isSelected ? ' is-active' : ''}`}
                          onClick={() => setSelectedProductKey(prod.key)}
                          title="Ver el detalle de ventas de este producto"
                          style={{ cursor: 'pointer' }}
                        >
                          <td>
                            <span 
                              style={{
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                width: 24,
                                height: 24,
                                borderRadius: '50%',
                                fontSize: 11,
                                fontWeight: 700,
                                background: index === 0 ? '#fef3c7' : index === 1 ? '#f3f4f6' : index === 2 ? '#ffedd5' : '#f8fafc',
                                color: index === 0 ? '#b45309' : index === 1 ? '#475569' : index === 2 ? '#c2410c' : '#64748b',
                                border: '1px solid var(--border)'
                              }}
                            >
                              {index + 1}
                            </span>
                          </td>
                          <td>
                            <div className="font-semibold">{prod.name}</div>
                          </td>
                          <td className="muted text-xs font-mono">{prod.sku}</td>
                          <td className="num font-bold">
                            <span className="badge brand" style={{ fontWeight: 700 }}>
                              {prod.totalQuantity} uds.
                            </span>
                          </td>
                          <td className="num muted">{formatUSD(avgPrice)}</td>
                          <td className="num font-bold">{formatUSD(prod.totalUsd)}</td>
                          <td className="num muted">{formatVES(prod.totalVes)}</td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div 
                                style={{
                                  flex: 1,
                                  height: 6,
                                  borderRadius: 999,
                                  background: '#f1f5f9',
                                  overflow: 'hidden'
                                }}
                              >
                                <div 
                                  style={{
                                    height: '100%',
                                    borderRadius: 999,
                                    background: 'var(--brand-500, #2D2E32)',
                                    width: `${Math.min(100, Math.max(0, sharePercent))}%`
                                  }}
                                />
                              </div>
                              <span className="text-xs font-medium text-muted" style={{ minWidth: 38, textAlign: 'right' }}>
                                {sharePercent.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {reportView === 'METODOS_PAGO' && (
          <>
            <div className="section-head">
              <h3>Distribución de Ventas por Métodos de Pago</h3>
              <span className="badge brand">{paymentMethodsList.length} métodos</span>
            </div>
            {paymentMethodsList.length === 0 ? (
              <MobileEmptyState title="No se registraron transacciones de pago en el rango seleccionado." />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Método / Cuenta de Pago</th>
                      <th className="num">N° Transacciones</th>
                      <th className="num">Total Recaudado USD</th>
                      <th className="num">Total Recaudado VES</th>
                      <th className="num">Ticket Promedio USD</th>
                      <th style={{ width: 170 }}>% del Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {paymentMethodsList.map((m, index) => {
                      const sharePercent = totalIncome > 0 ? (m.totalUsd / totalIncome) * 100 : 0;
                      const avgTicket = m.transactionsCount > 0 ? m.totalUsd / m.transactionsCount : 0;
                      return (
                        <tr key={m.method + '-' + index}>
                          <td>
                            <div className="font-semibold" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span 
                                style={{
                                  display: 'inline-block',
                                  width: 8,
                                  height: 8,
                                  borderRadius: '50%',
                                  background: 'var(--brand-500, #2D2E32)'
                                }}
                              />
                              {m.method}
                            </div>
                          </td>
                          <td className="num font-bold">
                            <span className="badge" style={{ background: '#f0f1f6', color: '#5f6572' }}>
                              {m.transactionsCount} ops
                            </span>
                          </td>
                          <td className="num font-bold">{formatUSD(m.totalUsd)}</td>
                          <td className="num muted">{formatVES(m.totalVes)}</td>
                          <td className="num muted">{formatUSD(avgTicket)}</td>
                          <td>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <div 
                                style={{
                                  flex: 1,
                                  height: 6,
                                  borderRadius: 999,
                                  background: '#f1f5f9',
                                  overflow: 'hidden'
                                }}
                              >
                                <div 
                                  style={{
                                    height: '100%',
                                    borderRadius: 999,
                                    background: 'var(--brand-500, #2D2E32)',
                                    width: `${Math.min(100, Math.max(0, sharePercent))}%`
                                  }}
                                />
                              </div>
                              <span className="text-xs font-medium text-muted" style={{ minWidth: 38, textAlign: 'right' }}>
                                {sharePercent.toFixed(1)}%
                              </span>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Card>

      {/* Modal de Detalle */}
      <SaleDetailModal 
        isOpen={Boolean(selectedMovementDetail)} 
        onClose={() => setSelectedMovementDetail(null)} 
        saleId={selectedMovementDetail?.id || ''} 
      />
    </div>
  );
};
