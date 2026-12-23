using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace WashBookPro.Api.Common.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkerLockoutCount : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<int>(
                name: "LockoutCount",
                table: "Workers",
                type: "integer",
                nullable: false,
                defaultValue: 0);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "LockoutCount",
                table: "Workers");
        }
    }
}
