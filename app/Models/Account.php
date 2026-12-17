<?php

namespace App\Models;

use App\Enums\AccountType;
use App\Enums\ConsumptionTaxCategory;
use Illuminate\Database\Eloquent\Builder;
use Illuminate\Database\Eloquent\Collection;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\ModelNotFoundException;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

class Account extends Model
{
    /** @var list<string> */
    public const BANK_COUNTER_EXCLUDED_NAMES = ['普通預金', '仮払消費税', '仮受消費税'];

    protected $fillable = [
        'code',
        'name',
        'type',
        'display_order',
        'is_contra',
        'default_consumption_tax_category',
    ];

    protected function casts(): array
    {
        return [
            'type' => AccountType::class,
            'display_order' => 'integer',
            'is_contra' => 'boolean',
            'default_consumption_tax_category' => ConsumptionTaxCategory::class,
        ];
    }

    public function isSelectableBankCounter(): bool
    {
        return ! in_array($this->name, self::BANK_COUNTER_EXCLUDED_NAMES, true);
    }

    public function normalBalanceIsDebit(): bool
    {
        $isDebitType = in_array($this->type, [AccountType::Asset, AccountType::Expense], true);

        return $this->is_contra ? ! $isDebitType : $isDebitType;
    }

    /**
     * @return Collection<int, self>
     */
    public static function balanceSheetAccounts(): Collection
    {
        return self::query()
            ->whereIn('type', [AccountType::Asset->value, AccountType::Liability->value, AccountType::Equity->value])
            ->orderBy('display_order')
            ->get();
    }

    public function scopeOfType(Builder $query, AccountType $type): Builder
    {
        return $query->where('type', $type->value);
    }

    public function scopeExpense(Builder $query): Builder
    {
        return $query->ofType(AccountType::Expense)->orderBy('display_order');
    }

    public function scopeAsset(Builder $query): Builder
    {
        return $query->ofType(AccountType::Asset)->orderBy('display_order');
    }

    public function scopeLiability(Builder $query): Builder
    {
        return $query->ofType(AccountType::Liability)->orderBy('display_order');
    }

    public function scopeEquity(Builder $query): Builder
    {
        return $query->ofType(AccountType::Equity)->orderBy('display_order');
    }

    public function scopeRevenue(Builder $query): Builder
    {
        return $query->ofType(AccountType::Revenue)->orderBy('display_order');
    }

    public static function findByName(string $name): self
    {
        $account = self::where('name', $name)->first();

        if ($account === null) {
            throw new ModelNotFoundException("Account not found: {$name}");
        }

        return $account;
    }

    /**
     * @return Collection<int, self>
     */
    public static function expenseAccounts(): Collection
    {
        return self::expense()->get();
    }

    /**
     * @return Collection<int, self>
     */
    public static function revenueAccounts(): Collection
    {
        return self::revenue()->get();
    }

    /**
     * @return Collection<int, self>
     */
    public static function allOrdered(): Collection
    {
        return self::orderBy('display_order')->get();
    }

    /**
     * @return array<string, list<array{id: int, name: string, type: string, default_consumption_tax_category: string|null}>>
     */
    public static function groupedForSelect(): array
    {
        $typeLabels = [
            AccountType::Asset->value => '資産',
            AccountType::Liability->value => '負債',
            AccountType::Equity->value => '純資産',
            AccountType::Revenue->value => '収益',
            AccountType::Expense->value => '費用',
        ];

        $grouped = [];

        foreach (self::allOrdered() as $account) {
            $label = $typeLabels[$account->type->value] ?? $account->type->value;
            $grouped[$label][] = [
                'id' => $account->id,
                'name' => $account->name,
                'type' => $account->type->value,
                'default_consumption_tax_category' => $account->default_consumption_tax_category?->value,
            ];
        }

        return $grouped;
    }

    /**
     * Accounts that can be the counterparty of a bank CSV line.
     * The deposit account and the tax accounts are posted automatically.
     *
     * @return array<string, list<array{id: int, name: string, type: string, default_consumption_tax_category: string|null}>>
     */
    public static function groupedForBankImport(): array
    {
        $grouped = [];

        foreach (self::groupedForSelect() as $label => $accounts) {
            $selectable = array_values(array_filter(
                $accounts,
                fn (array $account) => ! in_array($account['name'], self::BANK_COUNTER_EXCLUDED_NAMES, true),
            ));

            if ($selectable !== []) {
                $grouped[$label] = $selectable;
            }
        }

        return $grouped;
    }

    /**
     * @return array<string, list<array{id: int, code: string, name: string, type: string, display_order: int, is_in_use: bool}>>
     */
    public static function groupedForSettings(): array
    {
        $typeLabels = [
            AccountType::Asset->value => '資産',
            AccountType::Liability->value => '負債',
            AccountType::Equity->value => '純資産',
            AccountType::Revenue->value => '収益',
            AccountType::Expense->value => '費用',
        ];

        $grouped = [];

        foreach (self::allOrdered() as $account) {
            $label = $typeLabels[$account->type->value] ?? $account->type->value;
            $grouped[$label][] = [
                'id' => $account->id,
                'code' => $account->code,
                'name' => $account->name,
                'type' => $account->type->value,
                'display_order' => $account->display_order,
                'default_consumption_tax_category' => $account->default_consumption_tax_category?->value,
                'is_in_use' => $account->isInUse(),
            ];
        }

        return $grouped;
    }

    public function isInUse(): bool
    {
        if (DB::table('journal_lines')->where('account_id', $this->id)->exists()) {
            return true;
        }

        if (DB::table('description_rules')->where('account_id', $this->id)->exists()) {
            return true;
        }

        if (DB::table('bank_import_rows')->where('suggested_account_id', $this->id)->exists()) {
            return true;
        }

        if (Schema::hasTable('opening_balance_lines') && DB::table('opening_balance_lines')->where('account_id', $this->id)->exists()) {
            return true;
        }

        return false;
    }
}
