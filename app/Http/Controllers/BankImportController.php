<?php

namespace App\Http\Controllers;

use App\Enums\BankImportRowStatus;
use App\Enums\ConsumptionTaxCategory;
use App\Http\Controllers\Concerns\ResolvesCompany;
use App\Http\Requests\ConfirmBankImportRequest;
use App\Http\Requests\StoreBankImportRequest;
use App\Http\Requests\UpdateBankImportRowRequest;
use App\Models\Account;
use App\Models\BankImport;
use App\Models\BankImportRow;
use App\Models\Company;
use App\Services\BankImportService;
use App\Services\DescriptionRuleMatcher;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Inertia\Inertia;
use Inertia\Response;
use InvalidArgumentException;

class BankImportController extends Controller
{
    use ResolvesCompany;

    public function __construct(
        private readonly BankImportService $bankImportService,
        private readonly DescriptionRuleMatcher $ruleMatcher,
    ) {}

    public function index(Request $request): Response
    {
        $company = $this->resolveCompany($request);

        return Inertia::render('bank-import/index', [
            'hasActiveFiscalYear' => $company->activeFiscalYear() !== null,
        ]);
    }

    public function store(StoreBankImportRequest $request): RedirectResponse
    {
        $company = $this->resolveCompany($request);

        if ($company->activeFiscalYear() === null) {
            return back()->withErrors(['file' => '会計期間が設定されていません。先に会計期間を設定してください。']);
        }

        try {
            $result = $this->bankImportService->import($company, $request->file('file'));
        } catch (InvalidArgumentException $e) {
            return redirect()
                ->route('bank-import')
                ->withErrors(['file' => $e->getMessage()]);
        }

        $redirect = redirect()
            ->route('bank-import.review', $result['import'])
            ->with('importSummary', [
                'total' => $result['total'],
                'new' => $result['new'],
                'duplicates' => $result['duplicates'],
                'out_of_period' => $result['out_of_period'],
                'detected_format' => isset($result['detected_format'])
                    ? $result['detected_format']->label()
                    : null,
            ]);

        if ($result['resumed'] ?? false) {
            $redirect->with('success', '未完了の取込があります。記帳を続けてください。');
        }

        return $redirect;
    }

    public function review(Request $request, BankImport $bankImport): Response
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $bankImport);

        $pendingRows = $bankImport->rows()
            ->where('status', BankImportRowStatus::Pending)
            ->orderBy('transaction_date')
            ->orderBy('id')
            ->get()
            ->map(function (BankImportRow $row) use ($company) {
                $suggestedAccountId = null;
                if ($row->withdrawal_amount > 0) {
                    $suggestedAccount = $this->ruleMatcher->suggestAccount($company, $row->description);
                    $suggestedAccountId = $suggestedAccount?->id;
                }

                $isDeposit = $row->deposit_amount > 0;
                $accountId = $isDeposit
                    ? Account::findByName('売上高')->id
                    : $suggestedAccountId;

                return [
                    'id' => $row->id,
                    'transaction_date' => $row->transaction_date->format('Y-m-d'),
                    'description' => $row->description,
                    'deposit_amount' => $row->deposit_amount,
                    'withdrawal_amount' => $row->withdrawal_amount,
                    'amount' => $isDeposit ? $row->deposit_amount : $row->withdrawal_amount,
                    'is_deposit' => $isDeposit,
                    'suggested_account_id' => $suggestedAccountId,
                    'account_id' => $accountId,
                    'consumption_tax_category' => null,
                    'has_qualified_invoice' => true,
                ];
            });

        $skippedRows = $bankImport->rows()
            ->where('status', BankImportRowStatus::Skipped)
            ->orderBy('transaction_date')
            ->orderBy('id')
            ->get()
            ->map(function (BankImportRow $row) {
                $isDeposit = $row->deposit_amount > 0;

                return [
                    'id' => $row->id,
                    'transaction_date' => $row->transaction_date->format('Y-m-d'),
                    'description' => $row->description,
                    'amount' => $isDeposit ? $row->deposit_amount : $row->withdrawal_amount,
                    'is_deposit' => $isDeposit,
                ];
            });

        return Inertia::render('bank-import/review', [
            'bankImport' => [
                'id' => $bankImport->id,
                'original_filename' => $bankImport->original_filename,
            ],
            'rows' => $pendingRows,
            'skippedRows' => $skippedRows,
            'accountGroups' => Account::groupedForBankImport(),
            'salesTaxCategories' => ConsumptionTaxCategory::optionsForSales(),
            'purchaseTaxCategories' => ConsumptionTaxCategory::optionsForPurchases(),
            'hasActiveFiscalYear' => $company->activeFiscalYear() !== null,
            'importSummary' => session('importSummary'),
        ]);
    }

    public function confirm(ConfirmBankImportRequest $request, BankImport $bankImport): RedirectResponse
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $bankImport);

        try {
            $this->bankImportService->confirmRows($company, $bankImport, $request->validated('rows'));
        } catch (InvalidArgumentException $e) {
            return back()->withErrors(['rows' => $e->getMessage()]);
        } catch (ModelNotFoundException $e) {
            return back()->withErrors(['rows' => '記帳に必要な勘定科目が見つかりません。']);
        }

        $pendingCount = $bankImport->rows()->where('status', BankImportRowStatus::Pending)->count();

        if ($pendingCount > 0) {
            return redirect()
                ->route('bank-import.review', $bankImport)
                ->with('success', '選択した取引を記帳しました。');
        }

        return redirect()
            ->route('bank-import')
            ->with('success', 'すべての取引の記帳が完了しました。');
    }

    public function skipRow(Request $request, BankImportRow $row): RedirectResponse
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $row->bankImport);

        try {
            $this->bankImportService->skipRow($company, $row);
        } catch (InvalidArgumentException $e) {
            return back()->withErrors(['row' => $e->getMessage()]);
        }

        $pendingCount = $row->bankImport->rows()->where('status', BankImportRowStatus::Pending)->count();

        if ($pendingCount > 0) {
            return back()->with('success', '取引をスキップしました。');
        }

        return redirect()
            ->route('bank-import.show', $row->bank_import_id)
            ->with('success', 'すべての取引の処理が完了しました。スキップした取引は「未記帳に戻す」で戻せます。');
    }

    public function unskipRow(Request $request, BankImportRow $row): RedirectResponse
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $row->bankImport);

        try {
            $this->bankImportService->unskipRow($company, $row);
        } catch (InvalidArgumentException $e) {
            return back()->withErrors(['row' => $e->getMessage()]);
        }

        return back()->with('success', '取引を未記帳に戻しました。');
    }

    public function history(Request $request): Response
    {
        $company = $this->resolveCompany($request);

        $imports = $company->bankImports()
            ->withCount([
                'rows as confirmed_count' => fn ($query) => $query->where('status', BankImportRowStatus::Confirmed),
                'rows as pending_count' => fn ($query) => $query->where('status', BankImportRowStatus::Pending),
                'rows as skipped_count' => fn ($query) => $query->where('status', BankImportRowStatus::Skipped),
            ])
            ->orderByDesc('imported_at')
            ->orderByDesc('id')
            ->paginate(25)
            ->through(fn (BankImport $import) => [
                'id' => $import->id,
                'original_filename' => $import->original_filename,
                'detected_format' => $import->detected_format?->label(),
                'status' => $import->status->value,
                'row_count' => $import->row_count,
                'confirmed_count' => $import->confirmed_count,
                'pending_count' => $import->pending_count,
                'skipped_count' => $import->skipped_count,
                'imported_at' => $import->imported_at->format('Y-m-d H:i'),
            ]);

        return Inertia::render('bank-import/history', [
            'imports' => $imports,
            'hasActiveFiscalYear' => $company->activeFiscalYear() !== null,
        ]);
    }

    public function show(Request $request, BankImport $bankImport): Response
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $bankImport);

        $rows = $bankImport->rows()
            ->with('journalEntry')
            ->orderBy('transaction_date')
            ->orderBy('id')
            ->get()
            ->map(function (BankImportRow $row) {
                $isDeposit = $row->deposit_amount > 0;
                $amount = $isDeposit ? $row->deposit_amount : $row->withdrawal_amount;
                $accountId = null;

                if ($row->status === BankImportRowStatus::Confirmed && $row->journalEntry !== null) {
                    $accountId = $this->bankImportService->resolveCounterAccountId($row->journalEntry, $row);
                } elseif (! $isDeposit && $row->suggested_account_id !== null) {
                    $accountId = $row->suggested_account_id;
                } elseif ($isDeposit) {
                    $accountId = Account::findByName('売上高')->id;
                }

                return [
                    'id' => $row->id,
                    'transaction_date' => $row->transaction_date->format('Y-m-d'),
                    'description' => $row->description,
                    'amount' => $amount,
                    'is_deposit' => $isDeposit,
                    'status' => $row->status->value,
                    'account_id' => $accountId,
                    'journal_entry_id' => $row->journal_entry_id,
                    'consumption_tax_category' => $row->journalEntry?->consumption_tax_category?->value,
                    'has_qualified_invoice' => $row->journalEntry?->has_qualified_invoice ?? true,
                ];
            });

        return Inertia::render('bank-import/show', [
            'bankImport' => [
                'id' => $bankImport->id,
                'original_filename' => $bankImport->original_filename,
                'status' => $bankImport->status->value,
                'imported_at' => $bankImport->imported_at->format('Y-m-d H:i'),
            ],
            'rows' => $rows,
            'accountGroups' => Account::groupedForBankImport(),
            'salesTaxCategories' => ConsumptionTaxCategory::optionsForSales(),
            'purchaseTaxCategories' => ConsumptionTaxCategory::optionsForPurchases(),
            'hasActiveFiscalYear' => $company->activeFiscalYear() !== null,
        ]);
    }

    public function updateRow(UpdateBankImportRowRequest $request, BankImportRow $row): RedirectResponse
    {
        $company = $this->resolveCompany($request);
        $this->authorizeImport($company, $row->bankImport);

        $validated = $request->validated();

        try {
            $this->bankImportService->updateRow($company, $row, $validated);
        } catch (InvalidArgumentException $e) {
            return back()->withErrors(['row' => $e->getMessage()]);
        }

        return back()->with('success', '取引を更新しました。');
    }

    private function authorizeImport(Company $company, BankImport $bankImport): void
    {
        if ($bankImport->company_id !== $company->id) {
            abort(404);
        }
    }
}
