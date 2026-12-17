<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Support\Facades\DB;

return new class extends Migration
{
    public function up(): void
    {
        if (! DB::table('accounts')->where('name', '売上高')->exists()) {
            return;
        }

        $exists = DB::table('accounts')
            ->where('code', '4102')
            ->orWhere('name', '受取利息')
            ->exists();

        if ($exists) {
            return;
        }

        DB::table('accounts')->where('display_order', '>=', 37)->increment('display_order');

        DB::table('accounts')->insert([
            'code' => '4102',
            'name' => '受取利息',
            'type' => 'revenue',
            'display_order' => 37,
            'is_contra' => false,
            'default_consumption_tax_category' => 'non_taxable',
            'created_at' => now(),
            'updated_at' => now(),
        ]);
    }

    public function down(): void
    {
        $deleted = DB::table('accounts')->where('code', '4102')->delete();

        if ($deleted > 0) {
            DB::table('accounts')->where('display_order', '>=', 38)->decrement('display_order');
        }
    }
};
