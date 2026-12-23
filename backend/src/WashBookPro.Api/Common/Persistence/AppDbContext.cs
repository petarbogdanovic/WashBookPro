using System.Reflection;
using Microsoft.EntityFrameworkCore;
using WashBookPro.Api.Modules.Auth.Entities;
using WashBookPro.Api.Modules.Customers.Entities;
using WashBookPro.Api.Modules.Reports.Entities;
using WashBookPro.Api.Modules.Tenants.Entities;
using WashBookPro.Api.Modules.Washes.Entities;
using WashBookPro.Api.Modules.Workers.Entities;

namespace WashBookPro.Api.Common.Persistence;

public class AppDbContext : DbContext
{
    private readonly ITenantContext _tenantContext;

    public AppDbContext(DbContextOptions<AppDbContext> options, ITenantContext tenantContext)
        : base(options)
    {
        _tenantContext = tenantContext;
    }

    public DbSet<Tenant> Tenants => Set<Tenant>();
    public DbSet<TenantOpeningHours> TenantOpeningHours => Set<TenantOpeningHours>();
    public DbSet<TenantLogo> TenantLogos => Set<TenantLogo>();
    public DbSet<User> Users => Set<User>();
    public DbSet<CustomerAccount> CustomerAccounts => Set<CustomerAccount>();
    public DbSet<Bay> Bays => Set<Bay>();
    public DbSet<Service> Services => Set<Service>();
    public DbSet<Customer> Customers => Set<Customer>();
    public DbSet<Reservation> Reservations => Set<Reservation>();
    public DbSet<Worker> Workers => Set<Worker>();
    public DbSet<Wash> Washes => Set<Wash>();
    public DbSet<WashExtra> WashExtras => Set<WashExtra>();
    public DbSet<AuditLog> AuditLogs => Set<AuditLog>();
    public DbSet<CashCount> CashCounts => Set<CashCount>();

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);

        foreach (var entityType in modelBuilder.Model.GetEntityTypes())
        {
            if (typeof(ITenantScoped).IsAssignableFrom(entityType.ClrType))
            {
                typeof(AppDbContext)
                    .GetMethod(nameof(ApplyTenantFilter), BindingFlags.NonPublic | BindingFlags.Instance)!
                    .MakeGenericMethod(entityType.ClrType)
                    .Invoke(this, [modelBuilder]);
            }
        }

        modelBuilder.Entity<Tenant>(b =>
        {
            b.HasKey(t => t.Id);
            b.Property(t => t.Name).IsRequired().HasMaxLength(200);
            b.Property(t => t.Slug).IsRequired().HasMaxLength(100);
            b.HasIndex(t => t.Slug).IsUnique();
            b.Property(t => t.Address).HasMaxLength(500);
            // No format validation on purpose — Serbian phone formats vary
            // (018/123-456, +381 61 111 1111, 060-1234567). Same reasoning as
            // Reservation.PlateNumber: the owner enters it once and sees a typo
            // themselves; a regex would reject more valid entries than it'd catch.
            b.Property(t => t.Phone).HasMaxLength(32);
            b.Property(t => t.BrandColor).HasMaxLength(7);
        });

        modelBuilder.Entity<TenantLogo>(b =>
        {
            b.HasKey(l => l.TenantId);
            b.Property(l => l.ContentType).IsRequired().HasMaxLength(32);
            b.Property(l => l.Version).IsRequired().HasMaxLength(64);
            b.HasOne<Tenant>().WithOne().HasForeignKey<TenantLogo>(l => l.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<TenantOpeningHours>(b =>
        {
            b.HasKey(h => h.Id);
            b.HasIndex(h => new { h.TenantId, h.Day }).IsUnique();
            b.HasOne<Tenant>().WithMany().HasForeignKey(h => h.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<User>(b =>
        {
            b.HasKey(u => u.Id);
            b.Property(u => u.Email).IsRequired().HasMaxLength(256);
            b.Property(u => u.PasswordHash).IsRequired();
            b.Property(u => u.Role).IsRequired().HasMaxLength(50);
            b.Property(u => u.RefreshToken).HasMaxLength(512);
            b.Property(u => u.PreviousRefreshToken).HasMaxLength(512);
            b.HasIndex(u => u.Email).IsUnique();
            b.ToTable(t => t.HasCheckConstraint("CK_Users_Email_Normalized", "\"Email\" = lower(btrim(\"Email\"))"));
        });

        modelBuilder.Entity<CustomerAccount>(b =>
        {
            b.HasKey(c => c.Id);
            b.Property(c => c.Email).IsRequired().HasMaxLength(256);
            b.Property(c => c.FirstName).IsRequired().HasMaxLength(100);
            b.Property(c => c.LastName).IsRequired().HasMaxLength(100);
            b.Property(c => c.PhoneNumber).HasMaxLength(50);
            b.Property(c => c.GoogleId).HasMaxLength(128);
            b.Property(c => c.RefreshToken).HasMaxLength(512);
            // A request that read the account before its password changed or was removed
            // must not write over it.
            b.Property(c => c.PasswordHash).IsConcurrencyToken();
            b.HasIndex(c => c.Email).IsUnique();
            b.HasIndex(c => c.GoogleId).IsUnique().HasFilter("\"GoogleId\" IS NOT NULL");
        });

        modelBuilder.Entity<Reservation>(b =>
        {
            b.HasIndex(r => new { r.BayId, r.StartsAt });
            b.Property(r => r.PlateNumber).HasMaxLength(16);
        });

        modelBuilder.Entity<Worker>(b =>
        {
            b.HasKey(w => w.Id);
            b.Property(w => w.Name).IsRequired().HasMaxLength(Worker.NameMaxLength);
            b.Property(w => w.PinHash).IsRequired();
            b.HasIndex(w => w.TenantId);
            b.HasOne<Tenant>().WithMany().HasForeignKey(w => w.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<Wash>(b =>
        {
            b.HasKey(w => w.Id);
            b.Property(w => w.Id).ValueGeneratedNever();
            b.Property(w => w.PlateNumber).IsRequired().HasMaxLength(Wash.PlateMaxLength);
            b.Property(w => w.ListPriceRsd).HasPrecision(10, 2);
            b.Property(w => w.PriceRsd).HasPrecision(10, 2);
            b.Property(w => w.PriceReason).HasMaxLength(Wash.ReasonMaxLength);
            b.Property(w => w.VoidReason).HasMaxLength(Wash.ReasonMaxLength);
            b.HasIndex(w => new { w.TenantId, w.StartedAt });
            b.HasIndex(w => new { w.TenantId, w.CompletedAt });
            // One wash per reservation; a voided wash frees it again.
            b.HasIndex(w => w.ReservationId)
                .IsUnique()
                .HasFilter("\"ReservationId\" IS NOT NULL AND \"VoidedAt\" IS NULL");
            b.HasOne<Tenant>().WithMany().HasForeignKey(w => w.TenantId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(w => w.Bay).WithMany().HasForeignKey(w => w.BayId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(w => w.Service).WithMany().HasForeignKey(w => w.ServiceId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne<Reservation>().WithMany().HasForeignKey(w => w.ReservationId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(w => w.StartedBy).WithMany().HasForeignKey(w => w.StartedByWorkerId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(w => w.CompletedBy).WithMany().HasForeignKey(w => w.CompletedByWorkerId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne<Worker>().WithMany().HasForeignKey(w => w.VoidedByWorkerId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<WashExtra>(b =>
        {
            b.HasKey(e => e.Id);
            b.Property(e => e.Id).ValueGeneratedNever();
            b.Property(e => e.PriceRsd).HasPrecision(10, 2);
            // A service is on a wash only once: an extra cannot be deleted.
            b.HasIndex(e => new { e.WashId, e.ServiceId }).IsUnique();
            b.HasOne<Tenant>().WithMany().HasForeignKey(e => e.TenantId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne<Wash>().WithMany(w => w.Extras).HasForeignKey(e => e.WashId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(e => e.Service).WithMany().HasForeignKey(e => e.ServiceId).OnDelete(DeleteBehavior.Restrict);
            b.HasOne(e => e.AddedBy).WithMany().HasForeignKey(e => e.AddedByWorkerId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<CashCount>(b =>
        {
            b.HasKey(c => c.Id);
            b.Property(c => c.OpeningCashRsd).HasPrecision(10, 2);
            b.Property(c => c.CountedCashRsd).HasPrecision(10, 2);
            b.Property(c => c.PosCardRsd).HasPrecision(10, 2);
            b.Property(c => c.Note).HasMaxLength(CashCount.NoteMaxLength);
            b.HasIndex(c => new { c.TenantId, c.Date }).IsUnique();
            b.HasOne<Tenant>().WithMany().HasForeignKey(c => c.TenantId).OnDelete(DeleteBehavior.Restrict);
        });

        modelBuilder.Entity<AuditLog>(b =>
        {
            b.HasKey(a => a.Id);
            b.Property(a => a.EntityType).IsRequired().HasMaxLength(50);
            b.Property(a => a.Action).IsRequired().HasMaxLength(50);
            b.Property(a => a.OldValue).HasColumnType("jsonb");
            b.Property(a => a.NewValue).HasColumnType("jsonb");
            b.Property(a => a.Reason).HasMaxLength(Wash.ReasonMaxLength);
            b.HasIndex(a => new { a.TenantId, a.At });
            b.HasIndex(a => new { a.TenantId, a.EntityType, a.EntityId });
            b.HasOne<Tenant>().WithMany().HasForeignKey(a => a.TenantId).OnDelete(DeleteBehavior.Restrict);
        });
    }

    private void ApplyTenantFilter<T>(ModelBuilder modelBuilder) where T : class, ITenantScoped
    {
        modelBuilder.Entity<T>().HasQueryFilter(e => e.TenantId == _tenantContext.TenantId);
    }
}
