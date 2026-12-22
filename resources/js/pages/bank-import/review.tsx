import { type TaxCategoryOption } from '@/components/consumption-tax-fields';
import { DataTable, DataTableHeader } from '@/components/data-table';
import { FlashAlert } from '@/components/flash-alert';
import { PageContainer } from '@/components/page-container';
import { PageHeader } from '@/components/page-header';
import { FilterToolbar } from '@/components/filter-toolbar';
import { StickyActionBar } from '@/components/sticky-action-bar';
import { SummaryStrip } from '@/components/summary-strip';
import { WorkflowSteps, bankImportSteps } from '@/components/workflow-steps';
import { Alert, AlertDescription } from '@/components/ui/alert';
import BankImportRowEditDialog from '@/components/bank-import-row-edit-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@/components/ui/select';
import { TableBody, TableCell, TableHead, TableRow } from '@/components/ui/table';
import AppLayout from '@/layouts/app-layout';
import { useIsTaxExempt } from '@/hooks/use-is-tax-exempt';
import { formatDate } from '@/lib/dates';
import { type BreadcrumbItem } from '@/types';
import { Head, router } from '@inertiajs/react';
import { Pencil } from 'lucide-react';
import { FormEventHandler, useEffect, useMemo, useState } from 'react';

interface AccountOption {
    id: number;
    name: string;
    type?: string;
    default_consumption_tax_category?: string | null;
}

const PURCHASE_BASE_CATEGORIES = new Set(['taxable_purchase_10', 'taxable_purchase_8_reduced']);

interface ImportRow {
    id: number;
    transaction_date: string;
    description: string;
    deposit_amount: number;
    withdrawal_amount: number;
    amount: number;
    is_deposit: boolean;
    suggested_account_id?: number | null;
    account_id?: number | null;
    consumption_tax_category: string | null;
    has_qualified_invoice: boolean;
}

interface SkippedRow {
    id: number;
    transaction_date: string;
    description: string;
    amount: number;
    is_deposit: boolean;
}

interface ImportSummary {
    total: number;
    new: number;
    duplicates: number;
    out_of_period?: number;
    detected_format?: string | null;
}

interface Props {
    bankImport: {
        id: number;
        original_filename: string;
    };
    rows: ImportRow[];
    skippedRows: SkippedRow[];
    accountGroups: Record<string, AccountOption[]>;
    salesTaxCategories: TaxCategoryOption[];
    purchaseTaxCategories: TaxCategoryOption[];
    hasActiveFiscalYear: boolean;
    importSummary: ImportSummary | null;
}

const breadcrumbs: BreadcrumbItem[] = [
    { title: 'ホーム', href: route('home') },
    { title: '銀行CSV取込', href: route('bank-import') },
    { title: '取引確認', href: '#' },
];

function formatAmount(amount: number): string {
    return new Intl.NumberFormat('ja-JP', { style: 'currency', currency: 'JPY' }).format(amount);
}

function findAccount(
    accountGroups: Record<string, AccountOption[]>,
    accountId: string | number | null | undefined,
): AccountOption | undefined {
    if (accountId === null || accountId === undefined || accountId === '') {
        return undefined;
    }

    const id = Number(accountId);
    for (const accounts of Object.values(accountGroups)) {
        const account = accounts.find((item) => item.id === id);
        if (account) {
            return account;
        }
    }

    return undefined;
}

function taxOptionsForAccount(
    account: AccountOption | undefined,
    isDeposit: boolean,
    salesTaxCategories: TaxCategoryOption[],
    purchaseTaxCategories: TaxCategoryOption[],
): TaxCategoryOption[] {
    if (account?.type === 'revenue') {
        return salesTaxCategories;
    }

    if (account?.type === 'expense') {
        return purchaseTaxCategories;
    }

    if (account?.type) {
        return [{ value: 'out_of_scope', label: '対象外' }];
    }

    return isDeposit ? salesTaxCategories : purchaseTaxCategories;
}

function initialAccountSelections(rows: ImportRow[]): Record<number, string> {
    const selections: Record<number, string> = {};
    for (const row of rows) {
        if (row.account_id) {
            selections[row.id] = String(row.account_id);
        }
    }
    return selections;
}

function initialTaxCategories(rows: ImportRow[], accountGroups: Record<string, AccountOption[]>): Record<number, string> {
    const categories: Record<number, string> = {};
    for (const row of rows) {
        if (row.consumption_tax_category) {
            categories[row.id] = row.consumption_tax_category;
            continue;
        }

        const account = findAccount(accountGroups, row.account_id);
        if (account?.default_consumption_tax_category) {
            categories[row.id] = account.default_consumption_tax_category;
        }
    }
    return categories;
}

function initialQualifiedInvoices(rows: ImportRow[]): Record<number, boolean> {
    const invoices: Record<number, boolean> = {};
    for (const row of rows) {
        invoices[row.id] = row.has_qualified_invoice;
    }
    return invoices;
}

export default function BankImportReview({
    bankImport,
    rows,
    skippedRows = [],
    accountGroups,
    salesTaxCategories,
    purchaseTaxCategories,
    hasActiveFiscalYear,
    importSummary,
}: Props) {
    const isTaxExempt = useIsTaxExempt();
    const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set(rows.map((r) => r.id)));
    const [accountSelections, setAccountSelections] = useState<Record<number, string>>(() => initialAccountSelections(rows));
    const [taxCategories, setTaxCategories] = useState<Record<number, string>>(() => initialTaxCategories(rows, accountGroups));
    const [qualifiedInvoices, setQualifiedInvoices] = useState<Record<number, boolean>>(() => initialQualifiedInvoices(rows));

    useEffect(() => {
        const rowIds = new Set(rows.map((row) => row.id));

        setSelectedIds((prev) => {
            const next = new Set([...prev].filter((id) => rowIds.has(id)));
            for (const row of rows) {
                if (!prev.has(row.id)) {
                    next.add(row.id);
                }
            }
            return next;
        });

        setAccountSelections((prev) => {
            const next: Record<number, string> = {};
            for (const row of rows) {
                next[row.id] = prev[row.id] ?? (row.account_id ? String(row.account_id) : '');
            }
            return Object.fromEntries(Object.entries(next).filter(([, value]) => value !== ''));
        });

        setTaxCategories((prev) => {
            const initials = initialTaxCategories(rows, accountGroups);
            const next: Record<number, string> = {};
            for (const row of rows) {
                const value = prev[row.id] ?? initials[row.id];
                if (value) {
                    next[row.id] = value;
                }
            }
            return next;
        });

        setQualifiedInvoices((prev) => {
            const next: Record<number, boolean> = {};
            for (const row of rows) {
                next[row.id] = prev[row.id] ?? row.has_qualified_invoice;
            }
            return next;
        });
    }, [rows, accountGroups]);

    const [processing, setProcessing] = useState(false);
    const [formErrors, setFormErrors] = useState<Record<string, string>>({});

    const errorMessages = useMemo(
        () => Object.values(formErrors).filter((message): message is string => Boolean(message)),
        [formErrors],
    );

    const missingAccountRowIds = useMemo(() => {
        return new Set(
            rows.filter((row) => selectedIds.has(row.id) && !accountSelections[row.id]).map((row) => row.id),
        );
    }, [rows, selectedIds, accountSelections]);

    const missingTaxRowIds = useMemo(() => {
        if (isTaxExempt) {
            return new Set<number>();
        }

        return new Set(rows.filter((row) => selectedIds.has(row.id) && !taxCategories[row.id]).map((row) => row.id));
    }, [rows, selectedIds, taxCategories, isTaxExempt]);

    const toggleRow = (id: number, checked: boolean) => {
        setSelectedIds((prev) => {
            const next = new Set(prev);
            if (checked) {
                next.add(id);
            } else {
                next.delete(id);
            }
            return next;
        });
    };

    const toggleAll = (checked: boolean) => {
        setSelectedIds(checked ? new Set(rows.map((r) => r.id)) : new Set());
    };

    const handleAccountChange = (rowId: number, accountId: string) => {
        setAccountSelections((prev) => ({ ...prev, [rowId]: accountId }));
        const account = findAccount(accountGroups, accountId);
        if (account?.type && account.type !== 'revenue' && account.type !== 'expense') {
            setTaxCategories((prev) => ({ ...prev, [rowId]: 'out_of_scope' }));
            return;
        }
        if (account?.default_consumption_tax_category) {
            setTaxCategories((prev) => ({ ...prev, [rowId]: account.default_consumption_tax_category as string }));
        }
    };

    const handleSkip = (rowId: number) => {
        router.post(route('bank-import.rows.skip', rowId), {}, { preserveScroll: true });
    };

    const handleUnskip = (rowId: number) => {
        router.post(route('bank-import.rows.unskip', rowId), {}, { preserveScroll: true });
    };

    const submit: FormEventHandler = (e) => {
        e.preventDefault();

        const confirmations = rows
            .filter((row) => selectedIds.has(row.id))
            .map((row) => ({
                row_id: row.id,
                consumption_tax_category: taxCategories[row.id] || null,
                has_qualified_invoice: qualifiedInvoices[row.id] ?? true,
                account_id: accountSelections[row.id] ? Number(accountSelections[row.id]) : null,
            }));

        setProcessing(true);
        setFormErrors({});
        router.post(route('bank-import.confirm', bankImport.id), { rows: confirmations }, {
            preserveScroll: true,
            onFinish: () => setProcessing(false),
            onError: (errors) => setFormErrors(errors as Record<string, string>),
        });
    };

    const [rowFilter, setRowFilter] = useState<'all' | 'deposit' | 'withdrawal' | 'missing'>('all');

    const filteredRows = useMemo(() => {
        return rows.filter((row) => {
            if (rowFilter === 'deposit') return row.is_deposit;
            if (rowFilter === 'withdrawal') return !row.is_deposit;
            if (rowFilter === 'missing') return missingAccountRowIds.has(row.id) || missingTaxRowIds.has(row.id);
            return true;
        });
    }, [rows, rowFilter, missingAccountRowIds, missingTaxRowIds]);

    const allSelected = rows.length > 0 && selectedIds.size === rows.length;

    const selectedTotal = useMemo(() => {
        return rows
            .filter((row) => selectedIds.has(row.id))
            .reduce((sum, row) => sum + (row.is_deposit ? row.deposit_amount : row.withdrawal_amount), 0);
    }, [rows, selectedIds]);

    return (
        <AppLayout breadcrumbs={breadcrumbs}>
            <Head title="取引確認" />
            <PageContainer size="full">
                <PageHeader
                    title="取引確認"
                    description={`${bankImport.original_filename} — 記帳内容を確認してください`}
                />

                <FlashAlert />

                <WorkflowSteps steps={bankImportSteps} currentStep="review" />

                <SummaryStrip
                    items={[
                        { label: '全件', value: `${rows.length}件` },
                        { label: 'スキップ', value: `${skippedRows.length}件` },
                        { label: '選択', value: `${selectedIds.size}件`, highlight: true },
                        { label: '選択合計', value: formatAmount(selectedTotal) },
                        {
                            label: '科目未選択',
                            value: `${missingAccountRowIds.size}件`,
                            variant: missingAccountRowIds.size > 0 ? 'warning' : 'default',
                        },
                        ...(!isTaxExempt
                            ? [
                                  {
                                      label: '税区分未選択',
                                      value: `${missingTaxRowIds.size}件`,
                                      variant: (missingTaxRowIds.size > 0 ? 'warning' : 'default') as 'warning' | 'default',
                                  },
                              ]
                            : []),
                        ...(importSummary?.detected_format
                            ? [{ label: '判別形式', value: importSummary.detected_format }]
                            : []),
                    ]}
                />

                {rows.length === 0 && skippedRows.length === 0 ? (
                    <div className="text-muted-foreground py-12 text-center text-sm">確認待ちの取引はありません</div>
                ) : rows.length === 0 ? null : (
                    <form onSubmit={submit} className="flex flex-col gap-4">
                        {errorMessages.length > 0 && (
                            <Alert variant="destructive">
                                <AlertDescription>
                                    <ul className="list-disc space-y-1 pl-4">
                                        {errorMessages.map((message) => (
                                            <li key={message}>{message}</li>
                                        ))}
                                    </ul>
                                </AlertDescription>
                            </Alert>
                        )}

                        <FilterToolbar sticky={false}>
                            {(
                                [
                                    ['all', 'すべて'],
                                    ['deposit', '入金のみ'],
                                    ['withdrawal', '出金のみ'],
                                    ['missing', '未選択あり'],
                                ] as const
                            ).map(([key, label]) => (
                                <Button
                                    key={key}
                                    type="button"
                                    size="sm"
                                    variant={rowFilter === key ? 'default' : 'outline'}
                                    onClick={() => setRowFilter(key)}
                                >
                                    {label}
                                </Button>
                            ))}
                        </FilterToolbar>

                        <DataTable>
                            <DataTableHeader>
                                <TableRow>
                                    <TableHead className="w-10">
                                        <Checkbox checked={allSelected} onCheckedChange={(c) => toggleAll(c === true)} />
                                    </TableHead>
                                    <TableHead>日付</TableHead>
                                    <TableHead>摘要</TableHead>
                                    <TableHead className="text-right">金額</TableHead>
                                    <TableHead>記帳方法</TableHead>
                                    {!isTaxExempt && <TableHead>税区分</TableHead>}
                                    <TableHead className="text-right">操作</TableHead>
                                </TableRow>
                            </DataTableHeader>
                            <TableBody>
                                {filteredRows.map((row) => {
                                    const amount = row.is_deposit ? row.deposit_amount : row.withdrawal_amount;
                                    const selectedAccount = findAccount(accountGroups, accountSelections[row.id]);
                                    const categoryOptions = taxOptionsForAccount(
                                        selectedAccount,
                                        row.is_deposit,
                                        salesTaxCategories,
                                        purchaseTaxCategories,
                                    );
                                    const hasMissing =
                                        missingAccountRowIds.has(row.id) || missingTaxRowIds.has(row.id);

                                    return (
                                        <TableRow
                                            key={row.id}
                                            className={hasMissing ? 'bg-red-50 dark:bg-red-950/20' : ''}
                                        >
                                            <TableCell>
                                                <Checkbox
                                                    checked={selectedIds.has(row.id)}
                                                    onCheckedChange={(c) => toggleRow(row.id, c === true)}
                                                />
                                            </TableCell>
                                            <TableCell className="whitespace-nowrap">{formatDate(row.transaction_date)}</TableCell>
                                            <TableCell>{row.description}</TableCell>
                                            <TableCell className="text-right whitespace-nowrap tabular-nums">
                                                <span className={row.is_deposit ? 'text-green-700 dark:text-green-400' : ''}>
                                                    {row.is_deposit ? '+' : '-'}
                                                    {formatAmount(amount)}
                                                </span>
                                            </TableCell>
                                            <TableCell>
                                                <div className="flex flex-col gap-1">
                                                    <Select
                                                        value={accountSelections[row.id] ?? ''}
                                                        onValueChange={(v) => handleAccountChange(row.id, v)}
                                                    >
                                                        <SelectTrigger
                                                            className={`w-48 ${missingAccountRowIds.has(row.id) ? 'border-red-500' : ''}`}
                                                        >
                                                            <SelectValue placeholder="勘定科目を選択（必須）" />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            {Object.entries(accountGroups).map(([groupLabel, accounts]) => (
                                                                <SelectGroup key={groupLabel}>
                                                                    <SelectLabel>{groupLabel}</SelectLabel>
                                                                    {accounts.map((account) => (
                                                                        <SelectItem key={account.id} value={String(account.id)}>
                                                                            {account.name}
                                                                        </SelectItem>
                                                                    ))}
                                                                </SelectGroup>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                    {row.suggested_account_id &&
                                                        accountSelections[row.id] === String(row.suggested_account_id) && (
                                                            <span className="text-muted-foreground text-xs">自動提案</span>
                                                        )}
                                                    {!row.is_deposit && (
                                                        <span className="text-muted-foreground text-xs">
                                                            売上の返金は「収益」の売上高を選択
                                                        </span>
                                                    )}
                                                </div>
                                            </TableCell>
                                            {!isTaxExempt && (
                                            <TableCell>
                                                <div className="flex flex-col gap-1">
                                                    <Select
                                                        value={taxCategories[row.id] ?? ''}
                                                        onValueChange={(v) =>
                                                            setTaxCategories((prev) => ({ ...prev, [row.id]: v }))
                                                        }
                                                    >
                                                        <SelectTrigger
                                                            className={`w-48 ${missingTaxRowIds.has(row.id) ? 'border-red-500' : ''}`}
                                                        >
                                                            <SelectValue placeholder="税区分を選択（必須）" />
                                                        </SelectTrigger>
                                                        <SelectContent>
                                                            {categoryOptions.map((option) => (
                                                                <SelectItem key={option.value} value={option.value}>
                                                                    {option.label}
                                                                </SelectItem>
                                                            ))}
                                                        </SelectContent>
                                                    </Select>
                                                    {PURCHASE_BASE_CATEGORIES.has(taxCategories[row.id] ?? '') && (
                                                        <label className="flex items-center gap-2 text-xs">
                                                            <Checkbox
                                                                checked={qualifiedInvoices[row.id] ?? true}
                                                                onCheckedChange={(checked) =>
                                                                    setQualifiedInvoices((prev) => ({
                                                                        ...prev,
                                                                        [row.id]: checked === true,
                                                                    }))
                                                                }
                                                            />
                                                            適格請求書あり
                                                        </label>
                                                    )}
                                                </div>
                                            </TableCell>
                                            )}
                                            <TableCell className="text-right">
                                                <div className="flex items-center justify-end gap-1">
                                                    <BankImportRowEditDialog
                                                        rowId={row.id}
                                                        isDeposit={row.is_deposit}
                                                        initialValues={{
                                                            transaction_date: row.transaction_date,
                                                            description: row.description,
                                                            amount: row.amount,
                                                            account_id: row.account_id ?? null,
                                                            consumption_tax_category: taxCategories[row.id] ?? '',
                                                            has_qualified_invoice: qualifiedInvoices[row.id] ?? true,
                                                        }}
                                                        accountGroups={accountGroups}
                                                        salesTaxCategories={salesTaxCategories}
                                                        purchaseTaxCategories={purchaseTaxCategories}
                                                        hasActiveFiscalYear={hasActiveFiscalYear}
                                                        trigger={
                                                            <Button type="button" variant="ghost" size="sm">
                                                                <Pencil className="size-4" />
                                                            </Button>
                                                        }
                                                    />
                                                    <Button type="button" variant="ghost" size="sm" onClick={() => handleSkip(row.id)}>
                                                        スキップ
                                                    </Button>
                                                </div>
                                            </TableCell>
                                        </TableRow>
                                    );
                                })}
                            </TableBody>
                        </DataTable>

                        <StickyActionBar>
                            <span className="text-muted-foreground text-sm">
                                <span className="text-foreground font-semibold">{selectedIds.size}件</span>を選択中
                            </span>
                            <Button type="submit" disabled={processing || selectedIds.size === 0}>
                                {processing ? '記帳中...' : `選択した${selectedIds.size}件を一括記帳`}
                            </Button>
                        </StickyActionBar>
                    </form>
                )}

                {skippedRows.length > 0 && (
                    <div className="mt-6 flex flex-col gap-3">
                        <div>
                            <h2 className="text-sm font-semibold">スキップした取引</h2>
                            <p className="text-muted-foreground text-sm">未記帳に戻すと、上の一覧から再度記帳できます。</p>
                        </div>
                        <DataTable>
                            <DataTableHeader>
                                <TableRow>
                                    <TableHead>日付</TableHead>
                                    <TableHead>摘要</TableHead>
                                    <TableHead className="text-right">金額</TableHead>
                                    <TableHead className="text-right">操作</TableHead>
                                </TableRow>
                            </DataTableHeader>
                            <TableBody>
                                {skippedRows.map((row) => (
                                    <TableRow key={row.id}>
                                        <TableCell className="whitespace-nowrap">{formatDate(row.transaction_date)}</TableCell>
                                        <TableCell>{row.description}</TableCell>
                                        <TableCell className="text-right whitespace-nowrap tabular-nums">
                                            <span className={row.is_deposit ? 'text-green-700 dark:text-green-400' : ''}>
                                                {row.is_deposit ? '+' : '-'}
                                                {formatAmount(row.amount)}
                                            </span>
                                        </TableCell>
                                        <TableCell className="text-right">
                                            <Button type="button" variant="ghost" size="sm" onClick={() => handleUnskip(row.id)}>
                                                未記帳に戻す
                                            </Button>
                                        </TableCell>
                                    </TableRow>
                                ))}
                            </TableBody>
                        </DataTable>
                    </div>
                )}
            </PageContainer>
        </AppLayout>
    );
}
